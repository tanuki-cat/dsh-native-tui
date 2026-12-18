# 插件实现全量审查记录（第二轮）

> 2026-12-15 只读审查，基线 `8a185cb`（含上一轮渲染性能修复 `412a8eb`）。本轮重新检查渲染热路径、流式 Markdown、CodeBuddy/Codex 适配器、runtime、输入命令层与会话生命周期；结论来自当前源码、只读 tsx 差分实验和现有基准脚本。审查阶段未修改源码。
>
> 处理状态：**已全部修复**。问题编号与最终答复一致（H=高，M=中，L=低）。逐项修复与验证结果见文末。

---

## 一、高优先（3 项）

### H1. `StreamMarkdown.freezeLongLiveBlock` 会破坏 Markdown 块语义

- **位置**：`src/ui/stream-markdown.ts:265-289`、`src/ui/stream-markdown.ts:188-192`
- **问题**：超过 4096 字符后，长块按换行或空白切开，每一段交给独立的 `Markdown` 组件。表格会丢掉表头上下文，列表和缩进代码会丢失块结构，段落会在切分处重新折行。
- **实测**：width=80、每次追加 10 字符时，列表在 4,100 字符、表格在 4,110 字符、有序列表在 4,100 字符首次与 `new Markdown(text).render(80)` 不一致；普通长段落到 4,140 字符时 53 行对 52 行。
- **测试缺口**：`tests/stream-markdown.spec.ts:184-203` 只断言 `toContain(prose.trim())`，没有断言逐行等价。
- **建议**：只在已证明块语义独立的顶层边界冻结；列表/表格/缩进代码等禁用 `freezeLongLiveBlock`；补逐次追加的等价性回归测试。

### H2. CodeBuddy finish 后 grace 可无限续期，超时后 body 读取仍可能挂起

- **位置**：`src/codebuddy/stream.ts:454-467`、`src/codebuddy/stream.ts:237-245`
- **问题**：`finish_reason` 后每轮重新调用 `nextWithinGrace(..., 2000ms)`；空 `data:` 帧或非法 JSON 走 `continue`，绕过 `if (finishReason !== undefined) break`。grace 到期后只 `guard.close()` 清 timer，没有 `idle.abort()` 或 `body.cancel()`，`framesWithIdleDeadline` 仍卡在 `await iterator.next()`。
- **实测**：每 5ms 发空 `data:` 帧，20ms grace 的 stream 在 500ms 后仍运行；finish 后不关闭 body，stream 返回后 `cancel` 未调用、fetch signal 未 abort。
- **建议**：finish 时记录绝对 deadline；grace 结束或正常退出时 abort/cancel body 并等待清理；补空帧/坏帧/心跳/不关闭 body 的回归测试。

### H3. Windows 下 `O_NOFOLLOW` 退化为 0，导出 containment 可被符号链接绕过

- **位置**：`src/runtime/files.ts:144`、`src/runtime/deliverables.ts:63-69`
- **问题**：`constants.O_NOFOLLOW ?? 0` 在 Windows 上为 0，`readBoundedFileNoFollow()` 实际跟随末级符号链接；`readContainedDeliverable()` 只 realpath 父目录。
- **影响**：Windows 的 `/export zip` 可能把 workspace 外的文件打进 bundle。
- **建议**：`O_NOFOLLOW` 不可用时用 `lstat` + 打开后 `fstat` 身份校验，无法确认则 fail closed。

## 二、中优先（11 项）

### M1. StreamMarkdown 单字符流式仍是 O(n²)

- **位置**：`src/ui/stream-markdown.ts:124`、`src/ui/stream-markdown.ts:300`
- **问题**：每次 `setText()` 做全文 `startsWith`，`scanBlocks()` 每次对全文 `lastIndexOf('\n')`；无换行长段落随长度超线性增长。
- **实测**：1 字符追加 8k→0.87s、16k→1.95s、32k→4.9s、64k→13.7s；现有 I 段基准只有 400 字符块。
- **建议**：append(delta) 快速路径，记录已扫描偏移只查新增后缀；补 token 粒度基准。

### M2. CodeBuddy 超时覆盖仍有缺口

- **位置**：`src/codebuddy/stream.ts:315-317`、`src/codebuddy/stream.ts:306`、`src/codebuddy/auth.ts:342`、`src/codebuddy/credits.ts:145`
- **问题**：非 2xx 响应 body 读取不在 idle guard 内；401 的 `reauthorize()` 在 guard 外；认证/计费 fetch 无自己的超时。
- **建议**：错误 body 与 reauthorize 纳入 guard；认证/计费请求加 `AbortSignal.timeout`。

### M3. 设置并发写入重试可能用旧快照覆盖新数据

- **位置**：`src/runtime/settings-write.ts:77-82`、`src/ui/commands/provider.ts:657-679`、`src/runtime/codex-command.ts:605-614`、`src/ui/commands/provider.ts:165-172`
- **问题**：冲突重试只拒绝数组索引路径；对象/数组的 `set` 是整棵子树覆盖。provider merge 用命令开始时快照 + 最新 revision，codex plan 确认后用旧 plan，provider remove 用确认前 revision。
- **建议**：确认/冲突后重新读取最新值并重算；容器级 set 冲突不自动重试。

### M4. 命令取消链不完整，精确命令 Enter 会选错子命令

- **位置**：`src/ui/commands/router.ts:138-145, 351-354`、`src/ui/commands/mcp.ts:150-165`、`src/ui/commands/catalog.ts:81,104,122,149`
- **问题**：`await deps.skills()` 后未检查 aborted，`/skill:` 取消仍发送；`/mcp reload` 循环无 aborted 检查；四个带子命令的命令缺 `keepExactSubmit: true`，精确输入 `/mcp` 等会补全为 `/mcp add`。
- **建议**：await 后检查 signal；四个命令补标志并补测试。

### M5. context window 元数据请求挂起会永久锁死该 route 的预算

- **位置**：`src/runtime/context-reading.ts:68-82`
- **问题**：`ContextModelBudgets.refresh()` 在 await `resolveModelInfo` 前占用 ticket，无 signal/timeout；挂起后后续 refresh 直接 return。
- **建议**：传入超时 signal，finally 清 ticket，dispose 时 abort。

### M6. Todo reminder fallback 缺少 Host 的 `maxReminderChars` 截断

- **位置**：`src/runtime/todo-reminder.ts:73-87`
- **问题**：Host reminder 有文本上限（默认 16384），fallback 直接拼全量 todos；每 8 步重复注入超大消息。
- **建议**：对齐 Host 截断规则，保留 anchor 与 TRUNCATION_NOTICE。

### M7. 预览缓存用全文做 key，清 transcript 后仍驻留

- **位置**：`src/ui/tool-output.ts:184-218`、`src/ui/transcript-renderer.ts:303-311, 353-367`
- **问题**：48 项缓存 key 直接拼入整个 raw；`TranscriptRenderer.clear()` 不清该缓存与 SourcePreview 缓存，只 refreshPalette 清。
- **建议**：内容哈希/弱引用 key，按字节预算淘汰，clear/切换会话清空。

### M8. 全屏 dock 的滚动位置跨会话切换保留

- **位置**：`src/ui/fullscreen-dock.ts:61`、`src/ui/app.ts:538-560`
- **问题**：offset 只在 render 时 clamp，不在 adopt/clearSubscriptions 复位。
- **建议**：给 `FullscreenDock` 加 `reset()` 并在 adopt/清空路径调用。

### M9. shutdown 与 release 竞态时仍会 re-attach 已销毁的订阅

- **位置**：`src/ui/app-session.ts:103-123`、`src/ui/app.ts:532-537`
- **问题**：release 抛错后的 catch 无条件 attach；`opened === previous` 也在检查 aborted 前 attach。回滚时只重新订阅，没恢复 `clearWait()` 清掉的 Working/TurnStatus/待办条。
- **建议**：attach 前检查 `shutdown.disposed`；拆开订阅清理和回合状态清理，失败回滚恢复旧会话状态。

### M10. deliverables 父目录校验到 open 之间仍有 TOCTOU

- **位置**：`src/runtime/deliverables.ts:63-69`
- **问题**：`realpath(dirname)` 后按字符串路径重新 open，父目录间隙被换为外部符号链接仍会被跟随。
- **建议**：open 后 fstat 与已校验目录 dev/ino 比对，或逐级 `O_NOFOLLOW`。

### M11. `collectToolCalls` 的 `maxCalls` 不限制扫描过程内存

- **位置**：`src/runtime/tool-log.ts:66-97`
- **问题**：只在 return 时 `order.slice(-maxCalls)`，扫描期间 byCall/order 和拼接结果随全量历史增长。
- **建议**：超过 maxCalls 时淘汰最旧 callId，或流式只保留最近 N 条。

## 三、低 / 改进（11 项）

- **L1** `src/ui/transcript-main-screen.ts:32-37`：离屏无 marker 行的所有 SGR-only 变化都被抑制，含语义性样式变化。
- **L2** `src/ui/transcript-window.ts:66-70` + `src/ui/app.ts:217-218`：切片重建后 hidden history notice 只出现一帧。
- **L3** `src/ui/app.ts:835-839`：Alt+↑/↓ dock 分支位于 overlay/switching/paste gate 之前。
- **L4** `src/codebuddy/errors.ts:112-115` + `src/codebuddy/stream.ts:80`：`businessCodeIn()` 只匹配 JSON，错误文本是 `(code N)`，业务码 hint 永不生效。
- **L5** `src/codebuddy/adapter.ts:437-467, 560-567`：caller abort 时 refresh 静默成功；并发 waiter 共用首个 caller signal。
- **L6** `src/codebuddy/credits.ts:222-243`：200 但非 JSON/空 body 会报 checked-in credit=0。
- **L7** `src/ui/settings-panel.ts:139-154`：宽度变化不使 fitList 缓存失效。
- **L8** `src/ui/commands/settings-tui.ts:242-245, 366-370`：reset 后显示仍为含 override 的旧值。
- **L9** `src/ui/status-line.ts:225-228`：Windows home 路径按 `/` 判界无法缩写。
- **L10** `src/runtime/git-branch.ts:164-168, 231`：缓存 gitDir=null 后 TTL 到期不再扫描。
- **L11** `src/runtime/metrics.ts:519-556`：缺 sessionStats 时 turns/decode fallback 与 Host 口径不同。

---

## 四、修复记录（2026-12-15）

处理状态：**全部已修复**。本轮共修改 35 个源码文件和 16 个测试文件（另新增本审查记录）。

### 高优先

- **H1**：删除无条件 `freezeLongLiveBlock()`；新增 `tryFreezeLongLiveBlock(width)`，只在 plain 折行与整个 Markdown 渲染逐行相等、且 prefix/suffix 拼接完全等于整块时才冻结；resize 时重新校验。补长列表/表格/富文本段落逐次追加等价性与 resize 回归。
- **H2**：finish 时记录绝对 `finishDeadline`，后续 grace 只用剩余时间；`streamChat` 的 finally 在结束/异常时 abort 请求信号释放挂起 reader；补空帧续期、stalled error body 超时测试。
- **H3**：`readBoundedPath()` 在 nofollow 路径先 `lstat` 并拒绝符号链接，open 后比较 `dev/ino`；Windows 无 `O_NOFOLLOW` 时不再退化为直接跟随。

### 中优先

- **M1**：`scanBlocks()` 记录 `probed` 偏移只查新增 newline，新增 `StreamMarkdown.append()` 供 `AssistantMessage` 的纯追加路径使用，避免每 token 全量 `startsWith`；补每字符追加基准。
- **M2**：非 2xx 错误 body 读取与 reauthorize 纳入 idle guard；`reauthorize` 接收 request signal；auth/credits 请求加 30s timeout，credits 读 body 异常转失败结果。
- **M3**：`writeSettingsOps` 冲突重试拒绝对象/数组容器子树；provider add 的 snapshot、merge、remove 均在确认后重读；codex models refresh 在确认后校验 models 快照。
- **M4**：`/skill:` 与未知命令 fallback 在 `deps.skills()` 后检查 abort；`/mcp reload` 循环前后检查 abort；7 个带子命令的命令补 `keepExactSubmit: true`。
- **M5**：`ContextModelBudgets.refresh` 增加 15s 超时 AbortController，finally 清 ticket，新增 `dispose()` 并接入 adopt/dispose。
- **M6**：`renderReminderText()` 对齐 Host 的 16,384 字符 `maxReminderChars` 截断和 anchor/truncation 顺序，补大列表测试。
- **M7**：预览缓存 key 改 SHA-256 内容摘要；`TranscriptRenderer.clear()` 清空 ToolOutput/SourcePreview 缓存。
- **M8**：`FullscreenDock.reset()` 并在 `clearSubscriptions()` 调用，会话切换不再沿用旧滚动偏移。
- **M9**：handover 的 release 失败、open 失败、same-session 分支都在 attach 前检查 aborted；wait 状态新增 snapshot/restore，失败回滚恢复 working/TurnStatus。
- **M10**：`readContainedDeliverable` 在读取后再次 realpath 父目录并要求未变化；文件 fstat 身份校验同时覆盖父目录切换间隙。
- **M11**：`collectToolCalls` 在扫描中超过 `maxCalls` 即从 Map/Set 淘汰最旧 callId，不再等 return 才截断。

### 低优先

- **L1**：main-screen 仅抑制 SGR 序列数量增加（新增语法高亮）的离屏样式变化，语义性颜色替换仍重绘。
- **L2**：引入 `HIDDEN_TRANSCRIPT_NOTICE` 与 sticky `historyHidden`，entries 切片重建后仍显示隐藏历史提示；补 160→切片→新增事件测试。
- **L3**：Alt+↑/↓ dock 分支增加 `hasOverlay`、`switching`、`isProcessingPaste` 门禁。
- **L4**：`businessCodeIn()` 同时接受 `(code N)` 渲染格式与 JSON。
- **L5**：CodeBuddy catalogue refresh 改共享 `AbortController` + waiter 集合，只有所有 waiter 取消才 abort，abort 的 caller 报告 `cancelled`；补并发 waiter 测试。
- **L6**：`checkIn` 对非 JSON/缺 code/缺 data 的 200 响应返回失败而不是 checked-in。
- **L7**：settings-panel fitList 缓存键加入 available/inner width。
- **L8**：`SettingsDescriptor` 加 `base`，reset 后显示 Host base 默认值而不是被覆盖的 effective value。
- **L9**：workspacePath 按 `/` 或 `\\` 路径边界缩写 home，支持 Windows 路径。
- **L10**：git-branch 的 `known === null` 视为未知，TTL 到期会重新 `findGitDir`。
- **L11**：无 sessionStats 的 fallback 按 Host 的 step/start、assistant/attempt、assistant/message、step/end 顺序统计 turns/steps/decode，并更新测试事件序列。

### 验证

- `pnpm check`：通过；155 个测试文件 / 2,311 项测试，typecheck 与 build 通过。
- `node scripts/fake-tty-todo-list.mjs`：四配置 PASS。
- `node scripts/fake-tty-todo-reminder.mjs`：standard + ptc PASS。
- `node_modules/.bin/tsx scripts/bench-transcript.ts`：I/J 段通过（长段落约 0.22ms last-40 中位，未闭合围栏约 0.04ms）。
- 新增回归：StreamMarkdown 逐次追加等价性 / resize；CodeBuddy grace / error body / 并发 waiter；上下文超时重试；命令取消；精确命令提交；settings 冲突 / reset / 默认值；dock reset；handover abort / wait snapshot；hidden-history notice；业务码 hint；checkIn HTML 响应；Windows 路径等。

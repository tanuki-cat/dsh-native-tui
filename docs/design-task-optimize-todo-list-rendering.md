# 待办清单卡片渲染

日期：2026-12-04；状态：已实施

## 目标与现状

`todo_write` 此前走通用工具卡片：标题把整个 `todos` 数组按 `key=value` 压进一行（`• Todo write todos=[{"content":…`），正文再重复一次 Host 的 `Updated todo list: 0 pending, 1 in progress, 4 completed.`。清单条数、完成进度和当前任务都淹没在原始 JSON 与重复摘要里，长列表在窄终端上尤其难读。

参考截图是一份终端待办清单：一行进度 `4/5 steps · Loading...`，其下以单层树形缩进逐条列出步骤——完成项是绿色 `√` 配次级文本，进行中项是橙色 `●` 配加粗任务名。清单本身不重复任何工具结果文案，首行用 `└` 连接标题。

## 实施方案

1. 新增 `src/ui/todo-card.ts`，从 `todo_write` 参数解析整表快照（`content` + `status`）。标题为 `• Todo write <完成>/<总数> steps`，调用未结束时追加 ` · loading…`；正文按模型写入顺序逐条渲染，首行沿用 `ToolBody` 的 `└` 缩进：
   - 完成：`palette.success('√ ')` + `palette.dim(content)`；
   - 进行中：`palette.warning('● ')` + `palette.bold(palette.warning(content))`；
   - 待办：`palette.dim('○ ' + content)`。
2. 不重排任务；完成的调用不再展示 Host 的 `Updated todo list: …`。失败或中断保留结果、`errorReason`、状态行与详情入口，与其他卡片的错误语义一致。
3. 折叠：默认显示 10 条，超出时补一行 `… N more steps` 并给出 `Show details · ctrl+o`；展开最多 200 条，超出标注 ` · preview limit`。任务行不换行、按实际列宽裁剪，避免后续标记离开字形列。
4. 参数不是整表快照（非 JSON、`todos` 非数组、条目缺少字符串 `content`，或状态不在 `pending | in_progress | completed`）时回退通用卡片，不渲染工具未接受过的状态。
5. PTC compact 子调用复用同一口径：`todo_write 1/3 steps · <当前任务>`；清空列表为 `0 steps · cleared`。
6. main-screen 把屏外标题的 ` · loading…` 消失视为生命周期变化，与 `Running` → `Ran` 一样延后到必要的完整重绘，避免为状态词清空 scrollback；可见行和重绘后的标题立即更新。比较时先按当前列宽重建旧标题，窄终端截断为 `loadin…` 的情况也能识别。
7. 通用卡片原本内联的错误/中断状态行抽到 `transcript-chrome.ts` 的 `toolStateRow`，由通用卡片与待办卡片共用，失败码格式不再有两份实现。

## 影响范围与约束

只改视图：工具执行、`todo/write` 事件、`todos` 投影、权限、导出和模型上下文不变。不新增依赖；`plain` 主题不输出 ANSI；宽窄终端与控制字符继续走既有转义和裁剪；每个源码文件不超过 1000 行。PTC 子调用仍在 `run_code` 卡片内以 compact 行展示（`todo_write 1/3 steps · …`），不额外生成清单卡片，与既有的子调用展示一致。

## 验证与验收

- `tests/todo-card.spec.ts` 覆盖标题进度、三种状态与写入顺序、清空列表、暗色 ANSI、折叠/展开、失败原因与详情、参数回退、单行约束、控制字符转义和 1/12/32/120 列宽。
- `tests/main-screen-cards.spec.ts` 覆盖 32/100 列下可见与屏外的 loading 收尾：屏外零重绘并保留旧标题，resize 后刷新；可见行立即更新。
- `tests/tool-preview.spec.ts`、`tests/approval-preview.spec.ts`、`tests/tool-labels.spec.ts` 同步 compact 摘要口径。
- `pnpm check` 通过；`node scripts/fake-tty-todo-list.mjs` 用真实 Host + 本地 mock 跑主屏/全屏 × 100 列 dark / 60 列 light，断言实际帧中的标题、三态标记颜色、清空提示、无重复结果、无审批、无错误与无行宽溢出。

## 实施与验证记录

- 新增 `todo-card.ts` 与 `tests/todo-card.spec.ts`；`ToolCard` 仅增加 `todo_write` 分支，参数不可信时继续落到原通用分支。
- `pnpm check` 通过：145 个测试文件 / 2,160 项测试，类型检查与构建成功。新增 13 项待办卡片回归和 2 项 main-screen 收尾回归；同步 compact 摘要、标签夹具与探针断言。
- `node scripts/fake-tty-todo-list.mjs`：4 组 PASS（main-screen/fullscreen × 100 列 dark / 60 列 light）。实际帧中标题为 `• Todo write 3/5 steps`，完成行为绿色 `√`、进行中行为黄色加粗 `●`，清空卡片为 `• Todo write 0 steps · cleared`；无 `Updated todo list:`、无审批、无错误、帧无溢出。
- `node scripts/fake-tty-tool-details.mjs`：本机仍在 `run_code` 的内层 `sandbox-exec` 处报 `sandbox-unavailable`（沿用既有沙箱边界），其 todo 摘要断言已同步到 `0/2 steps`；该探针未作为本轮通过证据。
- 未覆盖：物理终端窗口中的人工视觉验收；主屏滚动历史里的旧标题按既定规则延后到下一次完整重绘。

## 输入栏上方的固定待办条（2026-12-04 追加）

需求：清单不只在 transcript 中滚动；只要有进行中的待办，就要在输入框上方固定可见。回合结束后不应继续显示（见“可见性跟随回合”）。

实施方案：

1. 新增 `src/ui/todo-panel.ts`，读 Host 的 `todos` session projection。`todo_write` 无论原生调用还是 PTC 子调用都会写 `todo/write`，因此固定条与工具路径无关；投影未挂载、值为空或不是整表快照时整条隐藏。
2. 只在回合运行且存在 `in_progress` 时渲染，内容聚焦“现在与后续”：标题 `• Todo <完成>/<总数> steps`，其下列出进行中任务（黄色 `●` + 加粗）和后续待办（次级 `○`），最多 3 条，超出显示 `… N more steps`。已完成条目由计数表达；完整历史仍留在 transcript 的 `todo_write` 卡片。
3. 布局：`createTerminalSurface` 把 `TodoPanel` 放在 composerGap 与 `WaitStatusLine` 之间，fullscreen 的 VStack 与 main-screen 子组件顺序一致，即固定在输入栏上方、`• Working …` 行的上方。
4. 更新：`session-events` 在 `todos` projection 变化以及 `turn/start` / `turn/end` 时调用 `syncTodo`；`app` 侧读取快照并只在内容变化时请求重绘。切换会话时先清空，避免把上一会话的计划带到新提示符上方。
5. 宽度与安全：任务文本经 `toolLabel` 转义并折叠为单行，逐行按终端列宽裁剪；`plain` 主题不输出 ANSI。

验证与验收：

- `tests/todo-panel.spec.ts` 覆盖隐藏条件（无进行中、空列表、非法值）、进行中优先与折叠、三态配色、宽度裁剪、控制字符转义和变更检测。
- `tests/session-events.spec.ts` 覆盖 `todos` 投影变化仅同步本会话、其他 projection 键不触发，以及 turn 起止各同步一次。
- `node scripts/fake-tty-todo-list.mjs` 的四组真实 Host 帧新增断言：固定条出现过、位于输入提示符上方且包含进行中任务；第二次写空列表后固定条消失，而 transcript 的 `0 steps · cleared` 卡片保留。

实施与验证记录：

- 新增 `todo-panel.ts`（76 行）与 `tests/todo-panel.spec.ts`；布局、事件订阅与 `app` 接线分别落在 `app-lifecycle.ts`、`session-events.ts` 与 `app.ts`。
- `pnpm check` 通过：146 个测试文件 / 2,169 项测试，类型检查与构建成功。新增 7 项固定条回归与 2 项事件同步回归。
- `node scripts/fake-tty-todo-list.mjs`：4 组 PASS；抓取的主屏实际帧为 `• Todo 3/5 steps` / `  ● Run targeted cargo tests` / `  ○ Verify the checklist` / `• Working (0s · esc to interrupt)` / `› Ask DeepSeek Harness…`，固定条位于提示符上方；清空列表后的最终帧不再包含该条。

## 实时更新（2026-12-04 追加）

问题：transcript 的帧节奏（`TranscriptFrames`）按实测绘制成本自适应，流式繁忙时会退避到数百毫秒。`todo_write` 的卡片与固定条如果只等下一帧，就会先看到旧的清单或旧的进行中任务，即使数据早已到达。

实施方案：

1. `TranscriptFrames` 新增 `scheduleNow()`：取消等待中的 paced 定时器并立即重建一帧。重建结果与上一帧相同时仍跳过终端绘制，所以一次待办变化不会产生多余帧，也不会打乱后续的节奏自适应。
2. `session-events` 在 `todo_write` 的 `tool/call`、`tool/write`、`tool/result` 三处调用 `scheduleTranscriptNow()`：调用记录时画出清单，写入时画出固定条与新列表，结果到达时立刻去掉 `loading…`。并发多个 `todo_write` 用 callId 集合跟踪，turn 结束时清空。
3. `todo/write` 事件本身携带整表快照，固定条直接用它渲染，不再等待投影通知、也不额外读一次快照；`todos` projection 变化仍作为兜底，并把变化值直接传入。
4. 固定条的重绘只调用 `tui.requestRender()`，最坏延迟是一个 16ms 的 pi-tui 帧间隔；它与 transcript 的即时帧合并成同一次绘制。

验证与验收：

- `tests/app-lifecycle.spec.ts` 断言 `scheduleNow` 同步重建、取消已被超越的 paced 定时器，以及销毁后不再重建。
- `tests/session-events.spec.ts` 断言调用、写入、结果三处即时绘制，其他调用的结果不触发，写入的整表直接传给固定条。
- `pnpm check` 通过：146 个测试文件 / 2,172 项测试，类型检查与构建成功。
- `node scripts/fake-tty-todo-list.mjs` 四组复跑 PASS（主屏/全屏 × 100 列 dark / 60 列 light），固定条与卡片在实际帧中的表现不变。

## 可见性跟随回合（2026-12-04 修复）

现象：回合结束、等待行已变成 `Worked for 22s · 20:25` 回执后，固定条仍显示 `• Todo 4/5 steps` 与一条进行中任务。

原因：Host 的 `todos` projection 只在 `turn/start` 清空，`turn/end` 不清空；模型最后一条待办经常停在 `in_progress`。固定条原先只判断投影里有没有进行中项，于是回合结束后仍宣称有工作在进行。

修复：

- `TodoPanel` 增加 `setRunning`，渲染条件改为“回合运行 + 存在进行中”。
- `app` 维护回合状态 `working`：`beginWait`（`turn/start`、attempt start）置真；`turn/end` 的 `endWait` 置假、立即 `syncTodo` 并用 `frames.scheduleNow()` 重建 chrome，让 `Worked for …` 回执与条带的消失落在同一帧；会话切换/清理时一并置假并清空列表。
- 重绘只在“条带可见且列表变化”或“可见性变化”时请求，隐藏状态下不再为列表变化白画一帧。

验证：

- `tests/todo-panel.spec.ts` 新增“只在回合运行时显示”的回归。
- `scripts/fake-tty-todo-list.mjs` 增加第三次写入（回合结束时仍为 `in_progress`）：断言回合中条带可见，回合结束后的最终帧包含 `Worked for …`、条带消失、transcript 的 `• Todo write 0/1 steps` 卡片保留。四组 PASS。
- `pnpm check` 通过：146 个测试文件 / 2,173 项测试，类型检查与构建成功。

## 长回合刷新与队列可见（2026-12-07 修复）

现象：固定条在长回合里长时间停在 `• Todo 0/6 steps`（截图 `Working (3m 0s)`，transcript 已推进到实现阶段），被读成“渲染不更新”。

排查：渲染链路没有滞后。

- 当次会话 `native-tui-358c6e2c…` 的 turn 2 共 10m45s / 77 step，`todo/write` 只有 2 条：19:41:18（6 项、首项 `in_progress`）与 19:51:31（6 项全 `completed`），相隔 10m13s。截图时刻 `Working (3m 0s)` 对应 19:43:53，条带显示的就是当时最新整表；用当前代码重放该快照，输出与截图逐行一致。
- `TurnStatus` 的计时是回合级（`since ??= now`），秒级 ticker 每秒重绘 chrome，因此那一刻并非整屏冻结。
- 真实 Host 帧探针里同回合连续三次写入分别落在相邻帧（`0/3 → 1/3 → 2/3`），每次写入一帧内生效。
- 根因：条带只渲染模型写的整表，而 `tool-todo` 的 `config.reminder` 默认关闭、本插件预设只配了 `allowParallelInProgress`，模型在长回合里收不到任何对账提醒，于是整回合只有开头与结尾两次写入。

修复：

1. `presets/{standard,ptc,cordis}.patch.yml` 的 `tool-todo.config` 打开 `reminder: { enabled: true, intervalSteps: 8 }`：清单仍有未完成项且连续 8 个 assistant step 未更新时，Host 在下一步前注入一次对账提醒；`completed` 清单与未挂载 `todo_write` 的场景自动跳过，单条上限沿用 `maxReminderChars` 16K。`minimal` 预设没有 `tool-todo`，不改。
2. `session-events` 让 `tool/ptc-dispatch-start` / `tool/ptc-dispatch` 且 `name === 'todo_write'` 也走 `scheduleTranscriptNow()`：程序内子调用不产生 `tool/call`，此前清单行只能等 paced 帧，繁忙流下会落后数百毫秒；固定条本身仍由 `todo/write` 立即刷新。
3. 固定条在“回合运行 + 仍有 pending”时保留队列行（`TodoPanel.render`）：模型暂时没写 `in_progress` 时条带不再整条消失；全完成 2 秒停留、回合结束立即隐藏的语义不变。
4. `contextShape` 不再为与来源同名的 section 重复 label 与正文首行：提醒行显示为 `◇ context · todo-reminder`，原文只在展开时出现。

验证与验收：

- `tests/todo-panel.spec.ts`：队列可见并在回合结束时隐藏、仅 pending 也显示、空值与非法值仍隐藏。
- `tests/session-events.spec.ts`：PTC `todo_write` 两端各一次即时帧，其他子调用不触发。
- `tests/transcript.spec.ts`：同名 section 的 label 与正文去重。
- `scripts/fake-tty-todo-list.mjs`：新增“仅 pending”写入，实际帧出现 `• Todo 0/1 steps` + `○ Queued task`，回合结束后消失；四配置 PASS。
- `scripts/fake-tty-todo-reminder.mjs`（新增）：真实 Host + mock 模型连续 8 个 step 不改清单后注入提醒；实际帧出现 `◇ context · todo-reminder`、正文默认折叠、无重复来源名，PASS。
- `pnpm check` 通过：147 个测试文件 / 2,192 项测试，类型检查与构建成功。

## 渲染边界修正（2026-12-14）

审查发现两处不在常规流程里的边界：

1. `todoItems` 只检查 `content` 的类型和 `status` 枚举，没有对齐 Host `toTodoList` 的规范化规则。空白 `content`、trim 后重复的 `content` 和带多余字段的条目都会被 Host 拒绝，但 transcript 清单和 PTC compact 行仍会把它们画成正常的 `N/M steps` 清单。现在 `todoItems` 与 Host 一样 trim `content` 并拒绝空、重复和未知字段；`ToolCard` 的通用参数预览回退与 `todoTarget` 的 compact 摘要都复用这一解析，PTC 不再把非法条目静默滤掉后凑出正常计数。
2. `TodoPanel.setTodos` 在 `running=false` 时也会把全完成列表记入 `completed` 并启动 2 秒计时器。附着到上一轮留下全完成 `todos` projection 的空闲 Session 时，下一轮开始仍可能显示上一轮的 `Todo N/N steps` 停留条。现在只有 turn 运行中收到的全完成变更才进入停留态；新增回归证明 idle 快照不会启动计时器，同一快照在停留结束后也不会重新武装计时器或多请求重绘。

验证：`pnpm check` 通过：153 个测试文件 / 2,259 项测试、typecheck、build；`tests/todo-panel.spec.ts` 新增 2 项，`tests/todo-card.spec.ts` 与 `tests/tool-preview.spec.ts` 各新增 1 项并扩充原有非法快照断言；`node scripts/fake-tty-todo-list.mjs` 四配置 PASS，`node scripts/fake-tty-todo-reminder.mjs` PASS。

## PTC 预设 Todo 提醒失效（2026-12-14）

排查：时间戳帧探针显示 `todo/write` 到清单重绘约 15ms，渲染调度没有滞后；progress 长时间不变是因为 `ptc` 预设从不注入 Host 的 `todo-reminder`。最近的真实 Session 使用 `ptc` 预设，有 9 次 `todo/write`（只在任务开始和收尾），从无 `todo-reminder` 的 `user/message`，`Todo 0/4 steps` 因此会停留数分钟到十几分钟。

根因：Host `tool-todo` 的 `agent/pre-step` 提醒用 `ctx.tools.get('todo_write', agent) === undefined` 判断 Todo 工具是否可用。`ptc` 预设的 `tool-registry-ptc` 通过 `tools.setRoot()` 把 tool root 缩成只直接暴露 `run_code`，这个查询总是 undefined；但 `todo_write` 作为 PTC program 的 binding 仍然可以调用。standard 预设的查询能拿到 `todo_write`，所以同一提醒正常工作。

修复：新增 `src/runtime/todo-reminder.ts`，在 native-tui 插件装载时安装 `installTodoReminderFallback(ctx)`。它订阅 `session/event`，为每个 Session 记录最近一次未完成 `todo/write` 与之后累计的 `assistant/message` 数；在 `agent/pre-step` 的 `next()` 之后检查四件事：Host 的 `todoReminder` projection 已注册（说明 reminder 开启）、本步 decision 还没有 `todo-reminder`、`ctx.get('tools').get('todo_write', agent)` 为 undefined（Host 自己会跳过）、已连续累计 8 个未更新 step。满足时往 `decision.messages` 追加与 Host 相同 source/form/sections 的 `todo-reminder` snapshot。若 Host 能直接看到工具或已经自己添加提醒，则原样返回，避免 standard 下重复。`TODO_REMINDER_INTERVAL_STEPS = 8` 与 shipped 的 standard / ptc / cordis preset 保持一致；收到 reminder 或新的 `todo/write` 会重置计数，完成清单不提醒。

验证：`tests/todo-reminder.spec.ts` 8 项通过（阈值、Host 已有消息不重、工具直接可见时让给 Host、reminder 关闭、新快照重置、完成态、从 `todos` projection 初始化继续会话、已中止 step 不追加）；`tests/index.spec.ts` 的 effect 注册序号随新增监听 +1。`pnpm check` 通过：154 个测试文件 / 2,267 项测试、typecheck、build。`node scripts/fake-tty-todo-reminder.mjs` 从只跑 standard 扩为 **standard + ptc**，两者都 PASS 且逐帧断言只有 1 行 `◇ context · todo-reminder`（修复前 ptc 0 行、误判 Host 成功后 standard 曾出现 2 行）；`node scripts/fake-tty-todo-list.mjs` 四配置 PASS。

## 完整列表默认渲染（2026-12-15）

需求：待办不默认截断、不需要手动展开，直接渲染完整列表；完成项不从渲染列表移除。

改动：

1. `todo-card.ts` 移除 `COLLAPSED_STEPS=10`、`EXPANDED_STEPS=200`、`STEP_CHARS=1000` 与折叠计数行；`todoRow()` 成为卡片与固定条共享的行渲染函数，按状态着色，长任务文本只做单行规范化、不按字符数截断，由实际列宽裁剪。`renderTodoCard` 默认按写入顺序渲染全部任务（含完成项），成功卡片不再产生 `Show details · ctrl+o` 页脚；失败或中断的结果预览仍保留详情入口。
2. `todo-panel.ts` 移除 `MAX_TASKS=3` 和固定条折叠行，不再把已完成项只计入数字；回合运行期间按写入顺序显示完整列表，完成项以绿色 `√` 保留在原位，进行中 `●` 与待办 `○` 继续保留，全完成停留 2 秒仍显示全部勾选行，回合结束/切换会话/清空仍隐藏。
3. `README.md` 同步两处待办行为说明；不改变 Host 事件、`todos` projection、`todo_write` 执行、PTC compact 摘要或失败回退语义。

验证：

- `tests/todo-card.spec.ts`：12 条列表默认渲染全部任务且无折叠行/详情入口；251 条列表完整渲染并保留完成项原位；长任务在宽终端不按字符数截断。`tests/todo-panel.spec.ts`：固定条按写入顺序含完成项；260 条任务全部渲染；长任务不被字符上限截断；颜色、宽度与全完成停留断言同步。
- `scripts/fake-tty-todo-list.mjs`：真实 Host 的首次写入扩为 12 条（3 完成、1 进行中、8 待办），在主屏/全屏 × 100 列 dark / 60 列 light 四组实际帧中断言卡片与固定条均逐条渲染 12 条、无 `more step`/`Show details`，完成项保留原位；四配置 PASS。`node scripts/fake-tty-todo-reminder.mjs` standard + ptc PASS。
- `pnpm check` 通过：154 个测试文件 / 2,275 项测试、typecheck、build。

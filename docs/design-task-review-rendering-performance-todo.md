# 渲染、性能与功能问题审查记录

> 2026-12-15 只读审查。基线 `main` @ `72ae32b`（含未提交的待办完整列表渲染改动）。本次检查覆盖渲染链路、终端布局与交互、流式性能、运行时与 CodeBuddy/Codex 适配器；结论全部来自当前工作区源码、构建产物或现有基准脚本，不修改源码，也不重新运行全量 `pnpm check`。
>
> 当前状态：**已修复（2026-12-15）**。按严重度记录 10 项问题（高 3 项、中 4 项、低/改进 3 项），修复与验证记录见文末。

---

## 一、高（3 项）

### H1. 全屏模式下完整待办列表会挤出输入区、工作行与状态栏，且无法滚动查看

- **位置**：`src/ui/app-lifecycle.ts:160-176`、`src/ui/todo-panel.ts:82-101`
- **问题与根因**：全屏布局把 `header`、`goalPanel`、`todoPanel`、`waitStatus`、`editor`、`status` 都以 `basis: 'auto'` 放进 `VStack`，只有 transcript 是可伸缩的 `ScrollView`。`TodoPanel.render()` 现在无条件返回全部任务行；当待办超过终端可用高度时，pi-tui 的 `allocateStackSizes` 会压缩各固定子项，`paintBox` 对普通组件直接按分配高度裁剪，既不会滚动也不会省略。
- **实测证据**（使用当前 `dist/` 构建产物 + pi-tui `TuiAltScreen`，24 行终端）：
  - 30 条待办：屏幕只显示 `i transcript`、`Todo 0/30 steps` 和前 21 条任务，`WORKING`、`EDITOR` 均不可见，只剩 `STATUS`；
  - 20 条待办：Todo 行恰好占满屏幕，输入行和 Working 行完全消失。
- **影响**：用户无法看到正在输入的内容、当前回合状态或最后的状态栏；全屏是可选模式，但该回归直接影响刚改为完整渲染的待办条。
- **建议**：给固定条设置独立的可见行预算，或把 `goalPanel`/`todoPanel` 放入受限且可滚动的容器，同时为输入区、状态区保留最小高度；完整列表继续在 transcript 的 `todo_write` 卡片中完整展示。
- **验收点**：24 行及更矮终端下放入 20/30 条待办后，输入框、Working 行和状态栏仍可见；Todo 区有明确溢出提示且可滚动；主屏模式不回归。

### H2. `StreamMarkdown` 的长段落与未闭合围栏流式渲染每帧成本线性上升

- **位置**：`src/ui/stream-markdown.ts:148-180`、`src/ui/stream-markdown.ts:197-235`
- **问题与根因**：`scanBlocks()` 只在围栏外的空行处推进 `scan.split`。模型连续输出一个没有空行的长段落，或输出尚未闭合的长代码围栏时，`split` 停在起始位置；`sync()` 每帧仍执行 `this.text.slice(this.scan.scanned)`、`this.text.slice(split)` 并把整个未完成块交给 `Markdown.setText` 重解析、重排。
- **实测证据**（Node + 当前 `dist/ui/stream-markdown.js`）：
  - 单段落从约 8K 到 64K 字符，每帧 `setText + render(120)` 中位耗时从约 `2.6ms` 上升到 `19.5ms`；
  - 64K 字符按每帧追加 400 字符累计约 `1.56s`（160 帧）；
  - 未闭合长代码围栏到 32K 字符时每帧约 `0.75ms`，并随长度继续上升。
- **影响**：渲染与 Host 流读取共享同一事件循环；长段落/长代码流式输出会推迟 chunk 处理，放大 `decodeMs`，导致 `tok/s` 失真与流式卡顿。
- **建议**：对未闭合围栏按已完成行冻结前缀并保留围栏语言/状态；为无空行长段落提供有界增量渲染或尾窗口；避免每帧对整段做 `slice` 复制。
- **验收点**：64K 单段落和 32K 未闭合围栏的流式帧成本有界且不随全文长度线性增长；补充 `tests/stream-markdown.spec.ts` 回归，并在 `scripts/bench-transcript.ts` 增加单长段落与未闭合围栏用例（现有 H 段按空行分段，未覆盖本场景）。

### H3. 单卡点击展开后，`Ctrl+O` 全局切换与主题刷新会覆盖并丢失本地展开状态

- **位置**：`src/ui/transcript-renderer.ts:264-281`、`src/ui/transcript-renderer.ts:70-80`
- **问题与根因**：全屏下点击单张工具/context 卡片可独立展开，但 `toggleToolPreviews()` 无条件把每张卡设为新的全局 `toolsExpanded`；`refreshPalette()`/`MemoBlock.refreshPalette()` 也按全局状态重建卡片。单卡状态与全局开关没有分层保存。
- **实测证据**（当前 `dist/ui/transcript-renderer.js`）：
  - 点击展开卡片 A（footer 变为 `Hide details · ctrl+o`）后按两次 `Ctrl+O`（全局开→关），A 与其余卡片全部收起（`Show details · ctrl+o`），A 的本地展开状态丢失；再按第三次才全部展开；
  - 主题刷新（`refreshPalette()`）同样丢失单卡展开；`tests/terminal-theme.spec.ts:98-115` 的 preserving clicked expansion 测试只覆盖未切换全局开关的情况，因此无法捕获此回归。
- **建议**：分离 `globalExpanded` 与每卡 `localOverride`（或记录本地覆盖），`toggleToolPreviews()`/`refreshPalette()` 保留已点击卡片的独立状态；主题刷新只重建样式，不重置展开状态。
- **验收点**：点击单卡 → `Ctrl+O` 两次 → 单卡状态仍保留；再按一次全局切换符合预期；主题刷新后保留所有卡片状态。补 `tests/transcript-renderer.spec.ts` / `tests/terminal-theme.spec.ts` 回归。

---

## 二、中（4 项）

### M1. 待办固定条每次渲染都重新生成全部带样式行，长列表在流式帧中成本明显

- **位置**：`src/ui/todo-panel.ts:82-101`
- **问题与根因**：`TodoPanel.render()` 每次被 pi-tui 调用都会遍历全部任务、重新调用 `todoRow()` 生成 ANSI 字符串并 `clip()` 裁剪，没有缓存渲染结果。固定条是 `VStack` 常驻子项，流式帧、等待计时器每秒 tick、状态变化都会重新渲染。
- **实测证据**（plain 主题，当前 `dist/ui/todo-panel.js` 单次 `render(120)` 中位耗时）：100 条约 `0.41ms`、500 条约 `2.0ms`、2000 条约 `9.9ms`、5000 条约 `25ms`（纯 JS，未计终端写入）。
- **建议**：按 `(tasks, width, palette)` 缓存渲染行，列表或主题变化时失效；或复用 transcript 的按内容缓存思路。

### M2. `AssistantStream.append` 与 `project` 在长文本上是二次复杂度

- **位置**：`src/ui/transcript-stream.ts:28-58`、`src/ui/transcript-stream.ts:74-93`
- **问题与根因**：每次 `text-delta`/`reasoning-delta` 都用 `previous.text + text` 拼接，长文本每帧复制整段前缀；`project()` 每帧又对全部 parts 执行 `filter/map/join` 生成新字符串。`TranscriptRenderer` 每帧 `renderer.set()` 会触发 `reduce()`，即使内容未变也重复这些操作。
- **建议**：用字符串分片数组惰性 join，或在流式块上维护内容版本/脏标记，只有内容变化时重建投影。

### M3. 工具输出与代码预览在构造/渲染时同步高亮和重排大文本

- **位置**：`src/ui/tool-output.ts:156-190`、`src/ui/tool-output.ts:193-201`、`src/ui/code-execution-card.ts:157-186`、`src/ui/write-card.ts:73-82`
- **问题与根因**：`ToolOutput` 构造时同步执行 `literalToolText`、`stripTerminalSequences`、`highlightCode`（完整 highlight.js）和 `new Text`；`render()` 再对整段重新换行并切片。内容/参数变化的卡片会在构造阶段阻塞事件循环；折叠态高亮窗口 8192 字符，展开态可达 64K 字符。
- **建议**：按 `(raw, language, expanded)` 缓存 `ToolOutput` 结果；流式期间先渲染纯文本，settle 后高亮；大文本高亮移至空闲回调或限制在可见窗口。

### M4. 固定 dock 区缺少整体高度预算，Goal 长文本与矮终端同样可能挤压输入区

- **位置**：`src/ui/goal-panel.ts:93-102`、`src/ui/app-lifecycle.ts:160-176`
- **问题与根因**：Goal 的 objective 与 `blockedReason` 经 `toolLabel` 各保留 160 字符并各占一行；加上 Todo 条、`waitStatus`、`editor`、`status`、header，在 12–16 行的矮全屏终端中固定区很容易超过屏幕高度，当前没有 dock 高度预算或优先级分配。
- **建议**：为 dock 区域整体设高度预算，超限时优先保留输入框、状态行和工作行；Goal/Todo 截断到可滚动区域或单独弹层查看。

---

## 三、低 / 改进项（3 项）

### L1. 全屏 `VStack` 的压缩行为依赖 pi-tui 内部实现

- **位置**：`src/ui/app-lifecycle.ts:160-176`
- **说明**：所有固定项未声明 `shrink: 0` / `minSize`；`VStack` 的 `allocateStackSizes` 在超预算时按权重压缩所有可收缩子项。当前实测是排在前面的 transcript 与 Goal/Todo 先被压缩、尾部状态栏保留，但这属于库实现细节；升级 pi-tui 后可能变成状态栏或输入框先被裁掉。
- **建议**：显式声明各固定区的最小高度与 shrink 策略，不依赖默认分配顺序。

### L2. `ContextMessage` / `ToolCard` 的主题刷新按全局状态重建，丢失本地 `isExpanded`

- **位置**：`src/ui/transcript-renderer.ts:76-80`
- **说明**：与 H3 同源；`refreshPalette()` 传入 `{ ...options, toolsExpanded: expanded }` 但 `expanded` 在 `MemoBlock.refreshPalette()` 中优先取 `inner.isExpanded`，而 `toggleToolPreviews()` 已将 `inner.isExpanded` 覆盖为全局值。修复 H3 时一并处理。

### L3. `TranscriptRenderer.rebuild()` 每帧对全部 block 做深度相等比较

- **位置**：`src/ui/transcript-renderer.ts:415-435`
- **说明**：每次 `set()` 都调用 `sameTranscriptBlocks()` 逐 block 比较字段。当前基准显示 600 turns 重绘约 `0.1ms`，成本可接受；但 `maxTranscriptEntries` 调到数千时仍是每帧 O(retained blocks)。可改为依赖 reducer 的变更版本号跳过全量比较。

---

## 四、已核查但未发现新问题的部分

- `src/codebuddy/adapter.ts` 的并发目录刷新锁、失败退避与凭据变更绕过；`src/codebuddy/auth.ts` 的 `modifyRecord` 锁内刷新与并发 401 复用；`src/codebuddy/sse.ts` 的 4 MiB 缓冲上限与提前 `reader.cancel()`；`src/codebuddy/stream.ts` 的空闲超时与 401 重放；`src/runtime/http-body.ts` 的有界响应读取均具备明确保护。
- `src/ui/transcript.ts` 的窗口裁剪、`toolMemory` 有界回收、`TranscriptRenderer` 的按 block 身份复用、`StreamText` 的无换行可视行增量提交已有对应实现与既有测试/基准；本次未发现这些既有保护失效的新证据。
- 本次未重新运行全量 `pnpm check`；此前同一工作区的待办完整列表改动已通过 `pnpm check`（154 个测试文件 / 2,275 项测试、类型检查、构建）及 `fake-tty-todo-list.mjs` 四配置、`fake-tty-todo-reminder.mjs` standard + ptc。

---

## 五、建议处理顺序

1. **先处理 H1、H3**：确定性高、影响刚完成的完整待办列表与既有单卡展开交互，改动集中在 `app-lifecycle.ts`、`todo-panel.ts`、`transcript-renderer.ts`。
2. **再处理 H2、M1、M2**：长流式输出与长待办列表的热路径，涉及事件循环与流读取延迟；可用 `scripts/bench-transcript.ts` 与 `scripts/audit-perf.mjs` 回归。
3. **随后处理 M3、M4、L1–L3**：工具高亮缓存、dock 高度预算、显式布局约束、主题刷新状态保留与块比较优化。

## 六、验证基线

- 布局复现：当前 `dist/` 的 `TodoPanel` + `TranscriptRenderer` 挂载到 pi-tui `TuiAltScreen` / `VStack`，24 行终端、30/20 条待办，检查实际屏幕行。
- Markdown 基准：Node 直接调用当前 `dist/ui/stream-markdown.js` 的 `StreamMarkdown`，120 列，按 400 字符/帧追加，记录每帧 `setText + render` 耗时。
- 待办基准：plain 主题下直接调用当前 `dist/ui/todo-panel.js` 的 `render(120)`，统计 100 次中位与 p95。
- 交互复现：当前 `dist/ui/transcript-renderer.js` 的 `TranscriptRenderer`，鼠标点击展开卡片后执行 `toggleToolPreviews()` / `refreshPalette()`。
- 现有基准脚本：`node_modules/.bin/tsx scripts/bench-transcript.ts` 全部通过（A–H 段），其中 H 段（每 8 个短 delta 带空行）未覆盖 H2 的单长段落/未闭合围栏场景。

---

## 七、修复记录（2026-12-15）

- **H1 / M4 / L1**：新增 `src/ui/fullscreen-dock.ts`（`FullscreenDock`、`fullscreenDockBudget`）。全屏 Goal+Todo 共用按终端高度计算的视口预算（24 行→10 行、30 行→16 行、上限 18 行；12–16 行→3 行；<12 行隐藏），超出时末尾显示 `↕ a–b of n lines · scroll (wheel / alt+↑↓)`，支持鼠标滚轮与 `Alt+↑/↓` 滚动；`createFullscreenLayout` 为 VStack 各条显式声明 `grow`/`shrink`/`minSize`（editor≥3、Working≥1、status≥2、transcript≥1）。主屏仍直接渲染 `GoalPanel`/`TodoPanel`，完整显示列表。
- **H2**：`StreamMarkdown` 对未闭合顶层围栏按完整行冻结，冻结块补合成 closing fence 并裁掉首/尾边框行后与 live 部分拼接，保留原 opener 与语言行；无空行长块按换行/空白边界冻结，live 输入受 `LIVE_TAIL_LIMIT`（4096 字符）约束，reference 探测限制到局部行。新增围栏逐行流式等价与 64K 单段落有界输入测试；`scripts/bench-transcript.ts` 新增 I/J 段。
- **H3 / L2**：`MemoBlock` 持有 `localOverride`，`TranscriptRenderer` 以 block identity 维护 `localOverrides`；`toggleToolPreviews()` 只切换无本地覆盖的卡，`refreshPalette()` 重建样式时沿用本地状态；主题刷新与重建后单卡展开保留。
- **M1**：`TodoPanel.render` 按宽度缓存裁剪后的行；列表、可见性、完成 linger 到期及 `invalidate()`（app 主题回调调用）使缓存失效。
- **M2**：`AssistantStream` 的 part 改为分片数组并惰性 join，`project()` 仅在脏标记时重建并复用缓存。
- **M3**：新增 `src/ui/preview-cache.ts` 有界 LRU 与 palette tag；`ToolOutput` 按 (palette, language, expanded, limit, keep, error, raw) 缓存预处理结果与 Text；`SourcePreview` 缓存高亮换行后的 Text 行；`refreshPalette()` 清空缓存。pending 工具卡先按纯文本渲染、settle 后高亮；展开态高亮限制 32768 字符（其余 dim）；main-screen 对屏外纯颜色变化保持旧行，避免 settle 高亮触发全重绘。
- **L3**：`createTranscriptReducer` 新增 `version`（append/compact 变化时递增）；`TranscriptRenderer` 在新 entries/notice 均未变时直接返回快路径（不 reduce、不比较），普通路径也依 version 与 notice 引用跳过全量 block 比较。
- **验证**：`pnpm check` 通过（155 文件 / 2,296 项测试、typecheck、build）；`node scripts/fake-tty-todo-list.mjs` 四配置 PASS；`node scripts/fake-tty-todo-reminder.mjs` standard + ptc PASS；`node_modules/.bin/tsx scripts/bench-transcript.ts` 全段通过，I 段 64,800 字符 last-40 中位约 0.25ms、J 段 34,269 字符 last-40 中位约 0.04ms。`node scripts/fake-tty-transcript-presentation.mjs` 在本机因既有 sandbox backend 不可用（bash 调用失败）未能通过，与本次改动无关。

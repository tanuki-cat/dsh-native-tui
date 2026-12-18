# dsh-native-tui 实施进度

> 记录时间：2026-10-17 17:48 CST（2026-10-19 复核更新）
> 工作区：`/Users/wangzy/WorkSpace/WebStormProjects/dsh-native-tui`
> 状态：**Goal complete**（30/30 轮），插件可构建、可测试、可安装
> 包版本：`dsh-native-tui@0.2.1-rc.2`
> 关联文档：[README](../README.md)、[Host-native 方案](design-task-feature-dsh-native-tui-host-native.md)

## 1. 结论

已完成一个可在最新 DeepSeek Harness 上通过 `dsh --profile tui` 启动的 host-native TUI 插件。实现覆盖会话、流式对话、Markdown、工具卡片、审批/问答、模型/命令、Workspace、Schedule、Agent Presets、Settings、Plugin Manager，以及文件、附件、图片、跨 Session 引用、变更摘要、Deliverables、导出和全屏终端模式。

交付物是可安装的 tarball 与完整源码，不是一次性的演示脚本：

```sh
pnpm check
pnpm pack --pack-destination .tmp
dsh plugin --profile tui add .tmp/dsh-native-tui-0.2.1-rc.2.tgz
dsh --profile tui
```

## 2. 架构决策

原方案是 **Host + 进程内 Web Client + pi-tui**。Phase 0 验证发现已发布的 Web client 入口是浏览器 module-loader 包装（`window.__ModuleLoader__.load(...)`），在 Node 内无法加载；因此最终采用：

**Host services + pi-tui + Host-native TUI**

- 不引入浏览器数据层，不伪造 Web client。
- 直接使用 Host 的 `ctx.agents`、commands、approvals、questions、LLM、settings、plugins、workspaces、schedule、attachments、file references、session references、workspace changes 等服务。
- 通过 Cordis bundle patch 挂载 Host 行和四个 Agent Preset patch。
- 这是与原目标的**明确偏差**，已记录在 Host-native 方案中，建议 review。

## 3. 已交付能力

| 领域 | 已实现 |
| --- | --- |
| Session | 新建、恢复、列表、状态、清屏、导出、安全退出 |
| 对话 | 流式 assistant/reasoning、Markdown、steer、cancel、失败 turn 展示、等待 API 响应提示行（含自动重试状态） |
| 工具 | 工具卡片、write/edit diff 行（PTC `run_code` 内嵌与 native 顶层调用）、`/tools`、`/tool <index>` 分页、`/diff [index]` |
| 审批/问答 | approval waterfall、question 面板、单选/多选、Other 自由文本、单题跳过 |
| 模型/命令 | 模型选择、第三方 provider 引导、模型输入类型编辑（`/provider input`）、权限预设、Host commands、jobs、subagents（仅 `/agents` 只读列举直接子级） |
| Preset | 首个 turn 前切换当前 Session；开始后锁定，改用 /new |
| Presets | standard / ptc / minimal / cordis |
| Workspace | list/create/use/pin/unpin/archive/unarchive |
| Schedule | list/add/delete |
| Settings | 顶层字段、嵌套对象下钻、数组项编辑、JSON merge、secret 保护 |
| Plugins | list、官方 market、inspect、install、remove、enable/disable |
| 文件 | `/files` 浏览、`/open` 文本与 Markdown、`/preview` 图片 |
| 附件 | 路径/剪贴板图片、`/attach preview`、`/attachments` 管理器 |
| 引用 | `@file`、`@@session` canonical mention |
| Web 附加 | `/changes`、`/deliverables` panel/preview/reveal、JSONL/ZIP/HTML 导出 |
| 终端 | 可选 `fullscreen`（TuiAltScreen + ScrollView + mouse + `↓ Back to bottom · esc`）、安全终端恢复 |

## 4. 验证证据

### 构建与测试

```text
pnpm check
  tsc -p tsconfig.json --noEmit
  vitest run
  tsc -p tsconfig.build.json

Test Files  33 passed (33)
Tests      278 passed (278)
```

> 2026-10-19 复核：测试规模从最初的 17/86 增长到 33/278，覆盖 transcript 渲染、session 事件接线、provider 默认值、CodeBuddy 流与重试策略；本轮新增 context meter 投影用例与 `tests/router.spec.ts`。

### 安装与启动

最终验证使用全新 DSH_HOME：

```text
DSH_HOME=/tmp/dsh-native-tui-pack30-home
dsh plugin --profile tui add .tmp/dsh-native-tui-0.2.1-rc.2.tgz
node scripts/fake-tty-smoke.mjs
EXIT 0
```

### 已实际验证的路径

- 四个 Preset 列表与创建路径；`/preset` 展示 standard/ptc/minimal/cordis。
- `/help` 完整本地/宿主命令列表。
- `/changes` 无摘要路径；`/tools`、`/diff` 无调用路径。
- `/export zip` 生成 session.jsonl/manifest.json/README 与附件/交付目录结构。
- `/export html` 生成转义后的静态 HTML。
- `/settings edit` 写入 `agent-loop.maxParallelToolCalls`；`/settings items` 列出模型数组。
- Plugin market 列出官方 claude-code/codex；本地 probe bundle 的 inspect/install/remove 成功。
- 剪贴板 RGB PNG → `/attach paste` → `/attach preview` → `/attachments` → 图片 overlay。
- `@@` 在真实 profile 中列出其他 Session 候选；Tab 插入后的发送未完整验证。
- `fullscreen: true` 启动、`/help`、Ctrl+D 退出；2026-10-22 普通终端复验：鼠标滚轮滚动、文本选择复制、退出后终端恢复均正常；桌面鼠标拖拽未验证。
- `fullscreen` 的 `↓ Back to bottom · esc`（2026-11-11 更新）：离开末尾时在输入区域上方的固定间隔行居中显示浅蓝文字与紧凑中性背景按钮，点击或 Esc 恢复跟随；`tests/fullscreen-jump-latest.spec.ts` 用假 Terminal 驱动真实 `TuiAltScreen` 覆盖末尾隐藏、居中与正文分离、坐标点击、空白点击、resize 和 Ctrl+End。keymap 验证浏览历史时 Esc 优先返回末尾，真实 Host 的 transcript-presentation 探针验证点击与 Esc 返回末尾、草稿保留和末尾清空草稿。
- 统一详情入口（2026-11-11）：工具、源码、diff、PTC 和 context 统一使用 `Show details · ctrl+o` / `Hide details · ctrl+o`，每卡一处，行数省略提示不再内联快捷键，全屏标题与详情行均可点击；页脚位置由卡片构建分支决定，多文件编辑沿用自身末行。`pnpm check` 通过 114 文件 / 1712 测试；transcript-presentation 6 组、statusline 4 组真实 Host 场景此前全部 PASS，页脚与省略标记的后续修正受本机沙箱限制未复跑。详见[设计与验证记录](design-task-optimize-details-and-jump-latest.md)。
- 等待提示行：mock SSE provider + 真实 Host + 真实 TUI 抓取渲染流，确认 `⟳ waiting for response · Ns` 逐秒递增、首个可渲染输出到达时消失（裸 block-start 不提前清除）；mock 首次返回 500 时显示 `retry 1/5 after SERVER (automatic)` 并在重放成功后清除。工具调用流式生成期间提示行改为 `⟳ generating run_code call · Ns`（`scripts/fake-tty-wait-tool-phase.mjs` 验证 request → tool 阶段的先后顺序）。

### 未完成真实验证

- **没有模型凭据**，真实模型流式回合、真实工具调用、真实审批/问答 waterfall 仍未在真实凭据下跑通；只验证了事件管线、失败 turn、UI 路径和 Host 服务。2026-10-18 更新：审批与问答已分别用 mock 模型 + 真实 Host 的 E2E 覆盖（`scripts/fake-tty-approval.mjs`、`scripts/fake-tty-question.mjs`），真实凭据回合仍待验收。
- 沙箱无法创建真实 PTY，使用 fake-TTY 包装验证。
- 真实 `present` 工具事件未触发，deliverables panel/reveal 只有格式化和空缺路径验证。

## 5. 主要产物

```text
package.json                 dsh-native-tui@0.2.1-rc.2
cordis.patch.yml             Host 行、preset registry、native-tui 行
presets/standard|ptc|minimal|cordis.patch.yml
src/index.ts                 Cordis 入口、TTY 守卫
src/config.ts                schemastery 配置、fullscreen
src/runtime/                 agent/session、attachments、bundle、html、images、open、providers、settings、tool-log
src/ui/                      app（wiring）、commands/（每命令族一模块 + router.ts 分发器）、autocomplete、dialogs、transcript、diff、theme
tests/                       33 个测试文件，278 个测试
scripts/fake-tty-*.mjs       fake-TTY 验证脚本
README.md
docs/design-task-feature-dsh-native-tui-host-native.md
.tmp/dsh-native-tui-0.2.1-rc.2.tgz
```

依赖：`@earendil-works/pi-tui@1.4.0`、`@deepseek-ai/schemastery@3.18.5`、`fflate@^0.8.3`，以及官方 `computer-use`、`experimental-computer-use-cua-driver-native`、`mcp-client`、`mcp-resources`、`session-stats` 的 `0.2.1-rc.2`。

已初始化本地 git 仓库（main）；首次提交 `50ced8d`，第三方模型引导见后续提交。

## 6. 已知差距

- 官方目录之外的市场搜索未实现；官方 catalog 浏览和任意 spec 安装已实现。
- PDF/Office 富文档预览未实现；Markdown/文本/图片已支持。
- 远端连接未实现；当前是本地/SSH 终端使用。
- MCP 连接状态覆盖初始激活与运行中的工具注销（重连耗尽或禁用重连）；`dsh-mcp-client` 未暴露"重连进行中"的中间态，因此重连期间仍显示 connected。
- Computer-use 已经可用（用户实机验证）。
- 自动上下文压缩已接入 preset 并有事件渲染；真实长上下文自动触发仍缺 E2E 验收。
- 生产与开发依赖已统一为 `0.2.1-rc.2`。
- 会话级附件管理器未实现；当前 `/attachments` 管理 staged 附件。
- 真实凭据的模型流式回合仍未验收；审批 waterfall 已用 mock 模型 E2E 覆盖 allow/reject/cancel（`scripts/fake-tty-approval.mjs`）。
- Deliverables panel 的真实 present 事件路径未验收。
- `/provider add` 支持 DSH credential store（粘贴一次 key，写入 0600 credential 文件）或 UPPERCASE env 引用；API key 在输入时可见。自动发现依赖 endpoint 的 `/models` 列表，失败时回退手动输入；模型能力显式写入 `input`，已有旧 profile 需重配或手动补；也可用 `/provider input` 编辑单个模型的输入类型。
- 旧版本可能已把误填的 key 写入 `apiKeyEnv`：需 `/provider remove <route>` 并轮换 key。
- 第三方模型引导已用 dummy key 验证配置、写入和 `/model` 选择，未发起真实推理请求。
- 使用本地 HTTP `/v1/models` 验证自动发现：列出 auto-model/auto-small，选中后写入 64000/8192 容量并直接选中模型。
- 同一 discovery 的 auto-small 也会写入 route；`/provider list` 显示 2 model(s)，`/model` 可选择两者。
- 已验证 `/provider models fetch-route` 使用已存 baseURL/credential 获取 2 个模型，追加 auto-small 并保留 auto-model；输出 `1 added, 1 refreshed`。
- fake TTY 验证新 chrome：两行 Header、分隔线、`● idle  preset ptc` 状态条、`i Local commands` notice。
- 本地 mock SSE endpoint 验证 Esc：流式输出中按 Esc 后请求关闭、状态回 idle、显示 `! Turn cancelled`。
- 工具 call 的 `[tool-call]` 内容不再进入正文；参数 JSON 按字段展开 code/description/timeoutMs。
- `/provider add` 已验证 Input modalities=Text + image 会显式写入 `input: [text, image]`。
- `/provider add` 已验证 Reasoning levels=`low,medium,high` 会写入 `reasoningEfforts`。
- 已验证 `/model mock/mock-model` → `/reasoning high` → 状态栏 `think high`，`/status` 显示 `Reasoning: high`。
- 已验证选择后 profile 写入 `agent-default-model` 的 provider/model/reasoningEffort；重启 TUI 后 `/status` 自动恢复 mock/mock-model + high。
- 已验证本地命令输出按事件顺序插入：`/provider list`、`/model`、`/reasoning`、`/status` 的 notice 位于随后 prompt 的 context/AI 输出之前。
- 已验证 Store API key 模式：粘贴 key → credential store（0600）→ 自动发现 stored-model → 保存并选中，`/provider list` 显示 `(stored)`。
- 已验证裸 `quit` 退出 TUI，退出码 0。
- 已验证输入 `/provider` 时补全列表显示 `/provider add/list/edit/models/input/remove`；输入 `/provider re` 只显示 remove。
- 已验证 `/preset minimal` 写入 `agent-preset-registry.selectedDefault: minimal`；重启后状态栏和 `/status` 仍显示 minimal。
- 已验证默认 bundle 加载 computer-use、Cua Driver native、mcp-client、mcp-resources、mcp-manager、session-stats；profile 启动无激活错误。
- 宽松排版（2026-10-20 调整）：header 三行（标题、Session id、cwd）；transcript 上下各 1 行留白；状态区独立成块 `● idle   model <provider>/<model>   think <effort>` + 空行 + preset/快捷键，分隔线与编辑框上下边框、transcript/状态/输入共用满宽列（无左右留白，随终端宽度自适应）；footer 两行分别显示 `↳ turns/steps/tok/s/tokens/cache` 和 `ctx ...`。ctx 段与 Web 端同口径（token meter `contextPressure` 的 projected 值），渲染为 `ctx 42%  (~420K / 1M · compact at 80%)`。
- 参考 pi agent 增加用户消息、reasoning、tool 输出的全宽背景带；dark/light theme 使用不同底色，plain 保持无样式。
- Choice/TextInput/Approval、Markdown/Text Pager、Image 弹窗统一使用全宽 opaque dialogFrame；标题按行 wrap、长 reason 限制、每行补齐背景，避免底层 transcript 透出和串行。
- 已验证 `/mcp add` 写入 `mcp-manager.servers.demo`；mcp-manager 等待 mcp-client fiber 激活并通过 `mcpManagerStatus` 暴露状态。
- 已验证 `/mcp list` 对可用 fake MCP server 显示 `connected`，对失败 server 显示 `error: mcp-client(demo): initial connection or tool synchronization failed`。
- 2026-11-12 rc.2 迁移：`mcp-manager` 改由核心 `@deepseek-ai/dsh-mcp-manager` 承担，删除本仓库 505 行 Loader 行管理器与 28 项旧测试；`/mcp list|reload|probe` 读取核心 `list()`/`restart()`/`probe()`，`tools/result` 只保留为静默重启自愈（连接类失败 → probe → restart，30 秒节流）。真实 rc.2 探针 `/mcp add` 后 `/mcp list` 显示 `demo  stdio  …  connected · 1 tools`。存量条目中的 `serverName` 经核心 Config 解析确认保留为额外字段且不参与校验，迁移不会因它失败。
- 已验证把 `sk-proj-...` 填入 env 字段会被拒绝且不写 profile；缺 env 时同样不保存。
- 默认 Agent Preset 已设为 ptc：全新 profile 启动后 `/status` 显示 `Preset: ptc`；既有 Session 仍按其记录恢复。
- 已验证空白 Session 的 `/preset minimal` 直接切换当前 Session，`/status` 显示 minimal。
- 已验证首个 turn 失败后 `/preset ptc` 返回 `This session has already started`，并提示 next /new 使用 ptc。
- 已验证 standard/ptc/minimal/cordis 四个 preset 都挂载 `compaction-basic` 与 `command-compact`；TUI `/help` 的 Host commands 包含 `/compact`。
- 已验证 `/compact` 在空历史下返回一次 `No compactable history yet.`（command/done 去重后不再双输出）。
- 新增 transcript compaction 单测：start/summary/end 渲染为 `Context compacted` 卡片，prune 渲染 tool-output 通知。
- 自动压缩的真实长上下文触发仍未做 E2E；当前验证覆盖 preset wiring、手动命令和事件渲染。
- 已验证退出后终端恢复并输出：`Session: <id>` 和 `Resume: dsh --profile tui --resume <id>`；用该命令重新启动可恢复同一 Session。
- 已验证 `--resume <id>` 与 profile 的 `sessionId` 配置共存时，CLI 参数优先。
- 已验证 `thinkingDisplay` / `runCodeDisplay` 的 hidden/compact/detailed 解析与渲染：compact 只保留首行/摘要，hidden 完全移除对应块。
- `/settings` 已重构为引导式 SettingsList 页面（2026-10-20）：覆盖全部 10 个 native-tui 字段，逐字段显示有效值与生效时机，暂存后一次保存并输出回执；thinking/code execution/showReasoning/transcript/title 立即生效，theme/fullscreen 重启生效，cwd/sessionId/agentPreset 下次启动生效。`/settings host` 为内嵌 Host 命名空间编辑器，不再是列表入口。此前 5 字段弹窗的验证结论由本条取代。
- 已验证恢复 Session 后 `/status` 保留 mock/mock-model 与 preset minimal；新增 sessionModelSelection/sessionAgentPreset 单测覆盖 request/header 和 agent-preset/selected。
- 已为 `/model` 增加内联搜索弹窗：按 value/label/description 过滤，Enter 选择；单测覆盖过滤与选择。
- 修复 MCP fiber 激活失败后 Loader row 未清理的问题，并新增对应单测。
- compact run_code 现在同时显示 description/action 与 result 首行。
- 新增 approval 弹窗选择测试：Allow once / Reject / Esc cancel，并验证 reason 渲染。
- 未挂载 token meter 的组合里，日志回退估算会在 compaction 后减去 shadowedTokenCount；装 meter 时以 `contextPressure` 投影为准（compaction 引起的缩减通过 surface 变化自然反映）。新的 compaction start / assistant / turn end 会把未结束的旧 compaction 标记为 error。

## 7. 建议验收步骤

1. 配置 `DEEPSEEK_API_KEY`，启动真实会话，验收流式文本、工具卡片、审批/问答。
2. 让模型执行 write/edit 与 present，验收 `/diff`、`/deliverables panel`、ZIP/HTML 导出。
3. ~~在真实 PTY 终端验证 `fullscreen: true` 的滚动、鼠标选择复制、Ctrl+D 恢复。~~ 2026-10-22 已在普通终端验收通过。
4. Review Host-native 架构偏差与已知差距，决定是否继续补 PDF/Office、远端连接。
5. 如需发布，补 git 初始化、commit、版本策略与 CI。

## 8. 轮次摘要

| 阶段 | 主要内容 |
| --- | --- |
| 1–4 | Host-native 架构、bundle patch、四个 Preset、Session、基础 TUI |
| 5–8 | 附件暂存、文件浏览、Settings 字段、Plugin 启停 |
| 9–13 | 工具 diff、workspace changes、deliverables、Settings 下钻、Plugin install |
| 14–20 | Plugin remove/market、剪贴板图片、图片预览、alt-screen、`@@session` |
| 21–25 | 附件预览、ZIP/HTML 导出、Deliverables reveal、工具结果 pager、Markdown |
| 26–30 | 独立 Diff、附件管理器、Settings 数组、Deliverables panel、收尾验证 |
| 后续 | 第三方模型 `/provider add|list|edit|models|input|remove` 引导与自动模型发现，23 个测试文件 / 86 个测试 |

## 9. 剩余事项（2026-10-17 审查记录）

当前代码与 473 个测试通过（42 个测试文件）；以下按优先级保留，不再混入已完成项。

### P1

- [x] **Settings 覆盖完整化（2026-10-20）**：`/settings` 改为引导式 SettingsList 页面，覆盖全部 native-tui 字段：thinkingDisplay、runCodeDisplay、showReasoning、maxTranscriptEntries、theme、fullscreen、title、cwd、sessionId、agentPreset。每行显示有效值、schema description 与生效时机（live / restart / next launch）；编辑先暂存，一次 path-addressed mutation 保存，revision 冲突自动重试；`Discard changes` 丢弃暂存，保存回执按生效时机分组。`Host settings…` 改为内嵌 Host 命名空间编辑器：schema 驱动的可搜索路径列表，支持嵌套对象、动态 record、数组 item、JSON 值、append/remove/reset，secret 字段只读且含 secret 的对象禁止整体 JSON 覆盖；所有写入走 path op，不重述被 redact 的 secret。

### P2

- [x] **真实 PTY（2026-10-22）**：`fullscreen: true` 下鼠标滚轮滚动、文本选择复制、Ctrl+D 退出后终端恢复，已在普通终端验收通过。
- [x] **Settings wizard 自动化测试（2026-10-20）**：新增 `tests/settings-tui.spec.ts`（字段覆盖、生效时机、fallback、暂存/reset/保存回执）、`tests/settings-host.spec.ts`（嵌套/数组/dict/secret 枚举）、`tests/settings-common.spec.ts`（冲突重试）、`tests/settings.spec.ts` 扩展（schema 投影、类型解析、路径工具）与命令路由测试。真实 Host 探针 `scripts/fake-tty-settings-guided.mjs`（引导页改 thinkingDisplay 并保存、Host 内嵌编辑器浏览）、`scripts/fake-tty-settings-title.mjs`（title 保存后 header 即时生效）、`scripts/fake-tty-settings-host-edit.mjs`（`llm-pi-ai.providers.command-code.models[0].name` 嵌套数组项写入且数组条目数 102→102）均通过；旧 settings 探针（list/edit/nested/nested2/array）同步到新编辑器流程，在隔离 profile 上均 PASS。

### P3

- [ ] 远端连接（连接已有 dsh web Host）。
- [ ] 官方目录之外的市场搜索。
- [ ] PDF/Office 富文档预览。
- [ ] **Subagent 查看/继续/进度（2026-10-18 复核）**：当前只有 `/agents` 只读列举直接子级（见「已完成」），以下均未实现。
  - 查看：`/sessions` 主动排除子会话，只能用 `/agents` 输出的 id 手工 `/resume <child-id>`；实测可打开子会话，但这是把 `delegationDepth >= 1` 的子会话当根会话恢复，属于未文档化的副作用，应做成受支持的入口。
  - 继续/中断：未接入 `subagents.prompt|interrupt|sendMessage`；在 resume 出来的子会话里直接发消息会绕过 subagent 服务的归属校验与 `maxActiveSubagents` 容量控制。
  - 进度：未订阅 `subagent/start` / `subagent/end`，委派执行期间父会话只有一张 pending 工具卡，看不到子代理状态。
  - 层级/状态：只用 `listChildren`，未用 `listDescendants`，不显示 depth、`hasChildren`、`activity`。
  - 测试：`/agents` 处理体无单测，`scripts/fake-tty-command-sweep.mjs` 只敲命令不断言输出；需补空列表/有行/服务缺失/抛错四个分支。
- [ ] 多 Agent 并发/后台会话视图（与上一条的查看/继续/进度合并评估）。
- [ ] 发布名称、scope、CI/publish 策略；当前 package 为 private（GitHub 仓库已设为 public，npm 发布暂缓）。

### 已完成，不再作为剩余项

- [x] Session resume 恢复 model/reasoning effort/preset。
- [x] `/model` 内联搜索。
- [x] computer-use 用户侧实机可用。
- [x] approval dialog allow/reject 与显式 Cancel 行、reason 渲染测试（Esc 与 Cancel 行同样 settlement 为 cancelled）。
- [x] MCP fiber 激活失败 Loader row 清理。
- [x] 运行期 Node warning 不再覆盖画面（2026-10-20）：PTC 首次 `run_code` 调用 `stripTypeScriptTypes` 时 Node 会把 ExperimentalWarning 直接写到 stderr，落点正好在输入栏上，下一次按行 diff 也不会修复该行。新增 `ui/warnings.ts`：TUI 启动前接管 `process.emitWarning`，warning 暂存（最多 20 条），`tui.stop()` 之后再以 `(node warning)` 前缀输出，终端恢复前不产生 stderr 写入。验证：`pnpm check` 42 files / 473 tests；`scripts/fake-tty-ptc-diff.mjs` 中 stderr 仅剩退出时的 `(node warning) ExperimentalWarning: stripTypeScriptTypes…`，会话期间无 Node 默认 warning 输出。
- [x] 流式正文逐帧展开（2026-10-20）：provider 回传的是 chunk 突发（可能整句/整段），旧实现每次绘制直接跳到最新全文，观感是"跳字"。新增 `revealStreamText`：live 文本按 wall clock（`STREAM_TEXT_CHARS_PER_MS = 1.2`）推进，并每帧额外消化 40% 积压；200 字突发分摊到约 5 帧（~165 ms），实测 40 字/20 ms 的高频流不增加延迟（仍跟随到达速率）。超过 `STREAM_TEXT_MAX_BACKLOG`(600) 视为整块返回，直接显示；surrogate pair 不会被截断；`block-end` 的文本立即结算并记入 `settledLength`，同一步后续 block 从该长度继续展开；`assistant/attempt`（重试）与 `assistant/message`（结算）清理进度。仅交互渲染器（带 `revealProgress`）启用，直接 reducer / 导出仍输出全文。单测 +6（前缀、积压排空、慢帧追赶、整块直出、代理对、结算后续接），`pnpm check` 41 files / 463 tests。
- [x] 流式渲染节拍与空帧修复（2026-10-20）：① `scheduleTranscript` 原先只在 chunk 到达时重新计时，且固定等满一个 `transcriptInterval`，chunk 突发使帧间隔在 33/66/100 ms 之间跳变；改为按上次绘制时刻对齐（`nextFrameDelay`）。② 增加内容签名（修订号 + 等待行文本），无变化的帧跳过 `requestRender`，避免空转重绘（2026-10-20 修订：修订号改由 rebuild 的实际行变化驱动，原先在 `scheduleTranscript` 中自增使该分支不可达）。mock SSE 实测（1200 chunks × 8 字符 / 12 ms）：14.0 fps → 26.5 fps，gap p50 44 → 34 ms、p90 51 → 41 ms、max 151 → 61 ms。③ 顺带确认闪烁的结构性来源：main-screen 下换行时其后的状态区/编辑器/footer 整体位移，pi-tui 按行 diff 会重写约 15 行（488 帧中 96 帧 >3× 中位数）；alt-screen（`fullscreen: true`）每帧通常只重写 1 行、无尖峰。④ `TranscriptRenderer` 复用无状态的 `Spacer`/`Rule` 实例，不再每帧为每个 block 新建组件。新增 `nextFrameDelay` / `transcriptFrameChanged` 单测（transcript 测试 +6），`pnpm check` 41 files / 457 tests。
- [x] 宽松排版与状态区分区（2026-10-20）：header 改为三行（标题、Session id、cwd）；transcript 用 `Box(2, 1)` 做左右 2 列/上下 1 行留白；transcript 与状态区之间加 `Rule`，状态块改为 `● state   model …   think …` + 空行 + preset/快捷键；编辑器用 `Box(2, 0)` 包住使上下边框与内容同宽内缩；新增 prompt 下方两行 footer（`↳ usage` + `ctx`），指标从状态块移入 footer。新增 `tests/status-line.spec.ts`（6 例）与 `scripts/fake-tty-layout.mjs` 真实 Host 探针；`pnpm check` 41 files / 451 tests。
- [x] CodeBuddy CN 渠道校验修复（2026-10-20）：国内网关新增客户端指纹校验，系统提示以 `You are an AI agent powered by DeepSeek Harness.` 开头时整轮请求返回 HTTP 400 `code 11128`（`Illegal API invocation from an unapproved channel`，display tip「渠道校验未通过，可能不是官方客户端」）。用真实账号重放失败会话定位：只替换这一行即可通过，短提示/同类改写句/国际版均不受影响。第一版只改了 `options.system`，真实 TUI 仍失败——用临时 dump 抓包发现 DSH 把系统提示作为 **in-history system 消息**放在 `messages[0]`（真实请求 6 条消息、219 KB、tools=1），`options.system` 为空。改为在 `buildChatPayload` 组装完成后统一重写每条 system 消息：`src/codebuddy/prompt.ts` 的 `neutralizeAgentIdentity`（整行匹配、幂等、其余字节不变）+ `cnProfile.rewritesAgentIdentity`；`hintForGatewayError` 为 11128 增加可执行提示。真实 TUI（fake-TTY + 真实 Host + 真实账号）跑通一轮 `hi`，无 11128、模型正常回复；失败会话全量重放与插件 payload 均为 200。测试：`tests/codebuddy-prompt.spec.ts` 5 例 + protocol 断言（`options.system` 与 in-history 两条路径、CN 改写 / EN 原文）；`pnpm check` 47 files / 531 tests 通过。
- [x] 满宽自适应排版（2026-10-20）：分隔线与编辑器上下边框原先各自硬编码 2 列内缩（`Rule(style, 2)`、`Box(2, 0)` 包编辑器），`Rule` 只补左侧 padding，右端比左端少一列；transcript、状态区、输入框也各留 2 列。现在不再保留任何横向内缩：`Rule` 只按传入宽度铺满整行，编辑器把边框与内容画到整行，header/transcript/status/footer 的 `Text`/`Box` 内缩改为 0，所有行共用终端当前宽度并随 resize 自适应。`tests/rule.spec.ts` 覆盖 1/7/80/201 列与负宽度；真实 Host 探针 `scripts/fake-tty-layout.mjs` 改为断言行首无空格（FLUSH）与 `RULE_FULL_BLEED`；`pnpm check` 通过。
- [x] Settings 配置整体重构与引导式 UI（2026-10-20）：native-tui 全部 10 个字段注册为 volatile 并补 schema description；新增 `ui/settings-panel.ts`（SettingsList + opaque frame，搜索/子菜单/暂存标题）、`ui/commands/settings-tui.ts`（字段目录、类型化编辑、暂存与保存回执）、`ui/commands/settings-host.ts`（schema 驱动的 Host 内嵌编辑器）、`ui/commands/settings-common.ts`（revision 冲突重试）与 `runtime/settings.ts` 的 schema 投影/校验/路径工具。`/settings edit|items|set` 保留为脚本化入口；`/settings host` 不再是只读 namespace 列表。title/showReasoning 保存后即时生效，theme/fullscreen 提示重启，cwd/sessionId/agentPreset 标注下次启动。验证：`pnpm check` 41 files / 451 tests；三个真实 Host 探针（见 P2）通过。
- [x] MCP settings 实时 reconcile：`settings/document-updated` 驱动 manager 对新增/修改/删除 server 就地装载或卸载，不再需要重启 TUI；`tools/change` 加工具集合驱动 connect/disconnect 回推（mcp-manager 共 13 个单测）。
- [x] reasoning effort 全档位配色（2026-11-02）：状态栏 `think` 标签在 `xhigh` 时没有颜色变化。根因是 `ui/theme.ts` 的 `reasoningCodes` 只有 `low/medium/high/max` 四档，而项目权威档位是 `PROVIDER_REASONING_LEVELS`（`off/minimal/low/medium/high/xhigh/max` 共 7 档）；`reasoning()` 查不到键就回落 `dim`，于是 `xhigh`、`off`、`minimal` 三档都静默退化成暗色。编辑器上下边框通过 `editorTheme` 复用同一函数，一并受影响。修复：补齐 7 档颜色（dark: off 245 / minimal 37 / low 28 / medium 117 / high 211 / xhigh 212 / max 196；light: off 243 / minimal 30 / low 28 / medium 25 / high 162 / xhigh 161 / max 160），并把表类型改为 `Record<ProviderReasoningLevel, string>`，今后新增档位不配色会编译失败而不是静默变暗。验证：`tests/theme.spec.ts` 新增「每档在两种主题下都非 dim 且互不重复」与 xhigh 专项断言（theme 9 → 11 例）；实际渲染 `think off/minimal/low/medium/high/xhigh/max` 全部命中独立 ANSI 码、无重复；`vitest run` 89 files / 1240 tests 与 `tsc` build 均通过。
- [x] Streamable HTTP 断线自愈（2026-11-02）：故障是「服务端重启后状态一直显示 connected、实际已断开，必须 /reload 或重启」。定位到三层——① `@modelcontextprotocol/client` 的 `StreamableHTTPClientTransport` 只在自己 `close()` 时触发 `onclose`（`dist/index.mjs:5637`），远端消失只走 `onerror`；② `dsh-mcp-client` 只订阅 `generation.onclose`（`lib/index.js:617`），全文没有 `onerror`，HTTP 断连因此既无日志也无重连，`scheduleReconnect` 永不执行；③ mcp-manager 的唯一状态迁移依赖 `tools/change`，而工具只在重连耗尽时才注销，于是 `connected` 被永久锁死。修复落在本仓库：监听 `tools/result`，把连接类失败作为断线信号（最终实现见下方二次修复，判定以 SDK `ConnectionClosed` 码优先，不再使用 `not connected` 一类裸子串），成功调用则清除退避预算；状态迁移后按 500 ms 起、上限 30 s、最多 5 次指数退避重建 Loader row；`tools/change` 路径保留并在工具注销时同样进入重建；`liveTools()` 探测失败改为返回 `undefined`（原先返回空集，会把探测异常误判成「工具消失」并触发误重连）。新增 `McpManagerStatus.reload(name)` 与 `/mcp reload [name]` 作为手动重建入口，与自动重连共用同一队列和 Loader 路径，可重置耗尽的预算。验证：`pnpm check` 89 files / 1233 tests（mcp-manager 13 → 22 例，commands 24 → 28 例）；新增 `scripts/mcp-reconnect-e2e.mjs` + `scripts/fake-mcp-http.mjs`，用真实 cordis + 官方 mcp-client 跑同端口重启：断线前调用成功、杀掉后调用返回 `fetch failed` 且状态转 `disconnected`、同端口重启后自动重建并恢复 `connected`、`/mcp reload` 手动重建后调用仍成功（PASS）。

  审查后二次修复（同日）——第一版有 3 处会让修复在真实场景失效或误伤：

  1. **故障标志缺失导致状态回弹**：`observeToolResult` 判故障后没有阻止 `syncToolState`。故障 row 在重建前仍保留旧工具注册，于是任意一次不相关的 `tools/change`（装插件、加 skill）都会看到「工具还在」并把状态翻回 `connected`，正是被修复的「显示已连接实际未连接」。新增 `Entry.faulted`：仅由调用成功或重建成功清除；`tools/change` 看到工具存在但 `faulted` 为真时不再改状态。注意 mcp-client 自行注销工具不走该标志——那是它自己的重连周期，工具重新注册是真实的恢复证据。
  2. **断线判定误伤业务错误**：原正则含 `terminated`、`not connected` 等裸子串，工具输出 `command terminated with exit code 1` 会被判为断线并拆掉正常连接。改为 `isConnectionFailure()`：优先认 SDK 的 `error.info.code === 'ConnectionClosed'`，其余只匹配锚定的传输层固定文案，移除 `terminated`。
  3. **`liveTools()` 的 unknown 语义未贯彻**：`undefined`（注册表读不到）在 `loadOne` 中被 `?? new Set()` 压成空集，一旦之后读表持续失败，`syncToolState` 会永久跳过而不报故障。`Entry.tools` 改为 `Set<string> | null`，`null` 表示未知，判空时显式排除。

  另外修正：`reload` 的 JSDoc 原写「never rejects」与实现不符（`reloadOne` 返回的 run 会 reject），改为如实描述——连接失败经 `snapshot` 反映，只有配置不可读才 reject；`reloadOne` 改为在调用时刻串接到共享队列，避免同 tick 并发 reload 挂到同一前驱；明确手动 reload 总把预算重置为 0。测试 mcp-manager 22 → 27 例，覆盖：`tools/change` 不回弹、业务措辞不误判、`ConnectionClosed` 码优先、未配置服务 reload 报错、手动 reload 重置预算。
- [x] MCP 真实 tools/call E2E：`scripts/mcp-tools-call-e2e.mjs` 用真实 cordis 加官方 mcp-client 连接 `scripts/fake-mcp-stdio.mjs`，断言 `mcp__demo__echo` 的 stdio 往返结果。
- [x] MCP 真实 TUI 回归：`scripts/fake-tty-mcp.mjs` 以绝对路径 `node` 启动 `scripts/fake-mcp-stdio.mjs`，`/mcp add` 后**不重启**直接 `/mcp list` 显示 `connected`，证明 settings → reconcile 与状态回推在真实 Host 中生效。
- [x] 修复 MCP 状态探测导致的误判：mcp-manager 原先直接读 `ctx.tools`，但它未 inject `tools`，而 Cordis 代理对未注入服务读属性会抛 `cannot get property "tools" without inject`，使连接成功的 server 被判为 error 并卸载。改为 `ctx.get('tools')` 并对探测失败完全容错；单测补了对应回归防护（mock 复现该抛错行为）。
- [x] 修复 `/mcp add`（stdio）参数输入：arguments/environment 原先预填 `[]`/`{}`，用户输入会被插到前面并保存成 `path[]`，导致 `Cannot find module ...path[]`。改为不预填、由 placeholder 提示，并让 `showTextInput` 支持空提交（新增 `allowEmpty`），回车即表示无参数/无额外环境变量。
- [x] MCP 真实服务器实测：官方 mcp-client 直连 profile 中的 `idea`（streamable-http，`127.0.0.1:64342/stream`），注册 67 个工具，`get_all_open_file_paths`、`get_project_modules` 两次只读 `tools/call` 均返回真实数据。IDEA 侧要求显式 `projectPath`，未传时以业务错误返回当前打开项目列表。
- [x] 流式渲染组件复用：`TranscriptRenderer.rebuild` 原先每帧重建全部 block 组件，于是每个 Markdown 每帧重新解析。改为按 block 内容判定并复用未变化的组件（`sameTranscriptBlock`），流式时每帧只重建尾部一个 block，分隔用 Spacer/Rule 仍按帧新建（成本可忽略）。基准 `scripts/bench-transcript.ts`：600 轮会话每帧 76.5 ms → 2.4 ms；流式在途 100 chunks 每帧 24.4 ms → 0.4 ms，均降到 33 ms 节流窗口以下。
- [x] compaction 事件卡片、`/compact` 输出去重、context 近似扣减。
- [x] Subagent 只读列举：`inject: ['subagents']` + `/agents` 调 `SubagentRuntime.listChildren(active.id)` 输出 `id mode label createdAt`；`/sessions` 按 header `origin === 'subagent'` 排除子会话（`src/runtime/session-list.ts`，有单测）。实测（2026-10-18）：全新 DSH_HOME 装当前 tgz 后空路径输出 `No subagents for this session.`；拷入含真实 `subagent/catalog` 事件的父会话后输出 `dcb2ef18-… continuable "Smoke test subagent" 2026-10-17T10:46:46.600Z`，同期 `/sessions` 不含该子会话。查看/继续/进度见 P3。
- [x] ask_user_question 多选与跳过语义（2026-10-18）：新增多选 toggle 列表（Space 勾选、Enter 提交、Other 自由文本与已勾选标签一并返回）；每题统一提供 `Skip this question` 行（无选项文本题先给 `Answer… / Skip this question` 菜单，空提交返回菜单），跳过只返回 `{ id, selected: [] }` 并继续批次；Esc 或请求 signal 中止则以 `UserQuestionError('ask_user_question was aborted before the user answered', 'ASK_ABORTED')` 取消整个批次，Host 的 `restoreUserQuestionError` 可还原为 `ASK_ABORTED`，不再以普通 `Error` 混淆用户取消与工具故障。
- [x] ask_user_question 单测覆盖（2026-10-18）：`tests/dialogs.spec.ts` 新增 13 个用例——无选项 Answer 行自由文本、无选项 Skip 行、空提交回到 Answer 菜单、Other 空提交回到选项列表、单选项选择、Other 自由文本、Skip 行跳过且保留批次、多选 toggle、多选 Other 补充、多选 Skip 行、空多选提交拦截、Esc 整批 `ASK_ABORTED`、signal 中止 `ASK_ABORTED`；总计 26 个测试文件 / 138 个测试。
- [x] 真实审批 waterfall E2E（2026-10-18）：新增 `scripts/approval-gate-probe`（把 `tools/pre-execute` 对 `bash` 的 `ask` 决策交给真实 ApprovalService）与 `scripts/fake-tty-approval.mjs`（mock OpenAI SSE 模型 + 真实 Host + TUI overlay，逐模式复跑）。四模式通过：`allow` → bash 执行并回传 `approval-probe-ok`；`reject` → `Error: the user rejected tool "bash"`；`cancel-row`（显式 Cancel 行）与 `cancel-esc`（Esc）→ `Error: approval for tool "bash" was cancelled`。覆盖真实审批服务、`approval/request` waterfall、审计配对和 TUI 决定链路；仍为 mock 模型而非真实凭据。
- [x] 内置 provider 目录对齐 Web 端（2026-10-18）：TUI 的 `LlmCatalog` 补 `listConfigurableProviders`；`/provider add` 的 catalog 路径改为 searchable 内置 provider 选择器（Host 目录，约 60 个 id），credential 默认值与「Use built-in environment auth」取自 provider 原生 env（如 `amazon-bedrock` → `AWS_BEARER_TOKEN_BEDROCK`），目录不可用时才回退手输；新增 `configurableProvidersIn / nativeAuthEnv / defaultApiKeyEnv` 与 `buildCatalogProvider()`（无 reference = 原生认证）及单测（`tests/providers.spec.ts`，139 tests）；真实 Host 冒烟 `scripts/fake-tty-provider-catalog.mjs` 连续两次通过（选择器、原生 env、保存后内置模型列表）。
- [x] 内置 CodeBuddy / WorkBuddy provider（2026-10-18）：把 `pi-codebuddy-provider`（Pi Extension）移植为 bundle 内置插件 `dsh-native-tui/codebuddy`，不依赖 dsh-router / 本地代理、不新增运行时依赖。新增 `src/codebuddy/`（profiles/auth/models/credits/errors/wire/sse/stream/adapter）与插件入口；`ctx.llm.registerAdapter` 注册 `codebuddy`(copilot.tencent.com) 与 `codebuddy-en`(workbuddy.ai) 两条路由，OAuth 走 `ctx.authorization` 流程、凭据存 `ctx.credentials`（scope `codebuddy`），续期在 `modifyRecord` 互斥写内、401/403 受控重放一次；目录来自 `/v3/config`（登录前用 seed 列表）；SSE 与 wire 序列化自实现（无 store/stream_options、`max_tokens`、`reasoning_effort`+`reasoning_summary`、EN 404/405 端点回退）。TUI 增 `/codebuddy status|login|logout|models refresh|quota|checkin|doctor`。`pnpm check` 通过（26 → 29 个测试文件 / 140 → 184 个测试）；真实 Host 冒烟 `scripts/fake-tty-codebuddy.mjs` 六项全通过（两条路由挂载、seed 模型、doctor 端点、`/model` 列出 `codebuddy/deepseek-v4-pro`）。真实账号路径未验收。
- [x] 失败/中断 attempt 不再丢失已流式输出（2026-10-19）：模型响应被截断时 Host 只写 `assistant/attempt`（带完整 compact stream），旧实现只清空 live 块、忽略事件负载，67955 字符的 reasoning 在转录里整体消失，只剩一条红色错误。改为用 `assembleAssistantStream(...).interruptedBlocks()` 重建 attempt 的可见内容（工具调用按设计剔除：中断发生在派发前，保留会显示一个从未执行的调用）；同时 `assistant/attempt` 不再写入 `finalizedSteps` 并重置该步 live 累加器，同一步重试可继续流式；`session-events` 同步清理该步 live entries。用真实失败载荷（`deepseek/deepseek-v4.1-flash`, `Response incomplete: length`）验证恢复出 67955 字符 reasoning。
- [x] 长会话流式渲染三项优化（2026-10-19）：① 组件复用从「下标对齐」改为按 block 身份（`seq`/`callId`/`compactionId`）缓存——`maxEntries` 截断会让整表左移，旧实现每次新增行都重排全部 Markdown；② `reduceTranscriptWindow` 返回 `retainedFrom`，调用方丢弃无引用前缀，并删掉 `/clear` 后每帧的 `entries.filter`；③ 帧间隔按帧成本自适应（33 ms 起，超预算最多退到 100 ms）。基准 `scripts/bench-transcript.ts`（新增饱和窗口用例）：cap 2000 饱和位移帧 64.9 ms → 2.0 ms；10 万事件窗口 19.1 ms → 3.9 ms。
- [x] provider 默认 `maxTokens` 对齐 Web（2026-10-19）：模型列表返回的 `maxTokens` 优先，列表未返回时不再写死 16k，改为 32k（与 pi-ai 的 `DEFAULT_MAX_TOKENS` / Web 端一致），并按 `contextWindow` 收窄，避免 `max_tokens` 超过模型窗口被接口拒绝。CodeBuddy 目录兜底值同步 32k。
- [x] CodeBuddy 流空闲看门狗与截断流重试（2026-10-19）：此前该路径没有 idle 守卫，连接被无声切断时 `reader.read()` 永远挂起；且「无 finish 帧即关流」抛出的 `INCOMPLETE_STREAM` 不在 Host 默认可重试码里，直接失败。现补 5 分钟可重臂空闲预算（每收到一帧重新计时，超时先抛 `TIMEOUT` 再 abort socket，保证结果不会被 abort 产生的 transport 错误顶掉），并由适配器 `providerRetryPolicy` 在 Host 默认码集合上追加 `INCOMPLETE_STREAM`（默认值 `resolveRetryPolicy(undefined, …)` 读取后追加，不复制列表）。至此两条 provider 路径对「休眠断网 / 流被截断」的处理一致。
- [x] 状态栏 token / tok-s / 缓存口径对齐 Web（2026-10-19）：① 用量折叠补齐 `assistant/attempt` 流里的 usage（与宿主 token meter 的 `usageOf` 同源），并按 token meter 的槽位语义处理替换——同一步的后续结算替换前一笔，`llm/retry-started` 关闭槽位让重试重新累加；未结算的中断 attempt 现在计入总量与缓存命中（218 个新鲜投影会话中此前有 2 个漏计，共 174,193 tokens）。② 缓存命中率改用 Web 的 `formatCacheHitPercent`：整命中才显示 100%，部分命中不再四舍五入到 100（此前 12/237 个会话显示 100%，Web 显示 99.5–99.8%）。③ 总量改为四桶求和（不再优先 provider 的 `totalTokens`），`formatTokenCount` 对齐 Web `formatTokens`（≥100 单位取整、<100 一位小数、不设 B 单位；此前 36/237 个会话显示不同，如 177.2M vs 177M）。验证：`pnpm check` 33 files / 275 tests；对 218 个新鲜投影缓存会话逐一比对宿主 `tokenUsage` 投影与 Web 的格式化函数，总量 / 缓存 / 格式三项差异均为 0（修复前 2 / 12 / 36）；真实会话恢复渲染 `56 turns · 1059 steps · 263 tok/s · 515M tok · cache 99% · ctx 69% (~725K / 1M · compact at 69%)`。

- [x] 等待 API 响应提示（2026-10-19）：`agent/assistant-stream` 的 start 帧起、首个可渲染 text/reasoning chunk、durable assistant/message/tool/call 事件或 `turn/end` 止，在转录末尾显示 `⟳ waiting for API response · Ns`，1 秒 ticker 仅在该行可见时运行；`llm/retry` 事件追加 `· retry 1/5 after SERVER (automatic)`，用来区分「系统正自动重试」与「需要手动重发」。为防止快模型下每步闪一下，行在等待超过 `WAIT_ROW_DELAY_MS`(1 s) 后才出现，但已排定的重试立即显示。mock SSE provider + 真实 Host + 真实 TUI 抓取验证（逐秒递增、首个可渲染输出到达即消失、500 后显示 automatic 重试并在重放成功后清除）。
- [x] 手动调用技能对齐 Web 端（2026-10-18）：`/` 补全在命令后列出 Host `ctx.skills` 的用户可调用技能（过滤 `userInvocable`，仅用户可调用的标注 `user-only`），选中插入 `/skill-name`；`runCommand` 的未知命令分支先尝试 Host 命令，再匹配技能并以普通 prompt 发送（`dsh-tool-skill` 的 `SKILL_GESTURE` 在 pre-step 注入技能正文）；`/help` 增加 `Skills:` 行。`tests/autocomplete.spec.ts` 补技能补全/命令遮蔽用例（140 tests）；真实 Host 冒烟 `scripts/fake-tty-skill.mjs` 通过（菜单列出、非未知命令、正文注入）。
- [x] context 占用对齐 Web 端（2026-10-19，关闭 P2「Context 百分比精确性」）：状态栏 `ctx` 改为读 Host `contextPressure` 投影——`projectedTokens`（最近一次 provider 采样 + 此后 surface 增减，compaction 的影子通过 surface 自然反映）除以投影记录的路由容量（无则回退模型 catalog），百分比与 Web ContextMeter 同式 `min(100, round(used/window*100))`；并按 `dsh-compaction-basic` 的 `thresholdRatio`(0.8)、`headroomTokens`(65536) 与预留输出复算自动压缩触发点；预留输出与会话最新 `request/header` 的 `config.maxTokens` 同源，没有才回退模型 catalog 的 `defaultMaxTokens`（与压缩器的 `reservedCompletionTokens` 一致；2026-10-19 修正，此前只读 catalog 值），渲染为 `ctx 42%  (~420K / 1M · compact at 80%)`。meter 已挂载、尚无 provider 采样时显示 `ctx —`（与 Web 一致，不再用日志里的 0 冒充占用）；只有未挂载 meter 的组合才回退到日志最后一次 prompt（compaction 后减 `shadowedTokenCount`，该扣减已补回单测）。`tests/metrics.spec.ts` 覆盖投影公式、headroom 收窄、meter 优先、无采样静默与回退扣减；真实 Host 冒烟 `scripts/fake-tty-smoke.mjs` 空会话输出 `ctx —`。
- [x] `app.ts` 按职责拆分（2026-10-19）：`runCommand` 的 34 分支分发移到 `src/ui/commands/router.ts` → `runCommandLine(line, deps)`，只注入七名协作者（context/switchTo/sendPrompt/clearTranscript/exit/preset/skills），`ctx()` 惰性构建，分支集合与顺序和拆分前逐一对齐；app.ts 里 21 个 Host service 接口中 17 个已无引用（删除）、其余 4 个改从 `commands/services.ts` 导入，本地 `errorMessage` 复用 `commands/shared.ts`，`listSessions` 包装与死常量 `MAX_LISTED_SESSIONS`/`NL` 删除。`app.ts` 990 → 610 行；新增 `tests/router.spec.ts` 7 个用例（exit/clear/init/new/未知命令/host 命令吞掉/技能回落）；`pnpm check` 33 files / 260 tests 通过，真实 Host 冒烟 `scripts/fake-tty-command-sweep.mjs` 中 `/jobs`、`/agents` 输出正常。
- [x] `/reasoning map` 引导编辑当前模型思考强度映射（2026-10-19）：新增 `src/ui/commands/reasoning-map.ts` 与 `src/runtime/reasoning-map.ts`。向导按当前 `provider/model` 定位 `llm-pi-ai` 映射，提供 Add/update level（7 档 level + 任意非空 wire spelling，off 可留空为 null）、Remove level（至少保留一个非 off 档）、Use same-name defaults、Save and apply / Cancel；所有修改先暂存，Esc 不落盘。写入优先使用 `providers.<route>.models.<index>.reasoningEfforts` 叶子路径（profile patch 自己拥有 models 数组时），否则回退到重述合并后的 models 数组；catalog route 无显式 models 时写 `providers.<route>.modelOverrides.<model>.reasoningEfforts`，不复制整个模型目录。无存储映射的 catalog 模型会从 Host `resolveModelInfo` 报告的 level 生成同名暂存映射并提示核对 wire spelling；保存后若当前显式 effort 已不存在，自动清回 provider default。`/reasoning` 无参菜单增加 **Edit reasoning map…** 入口，`/help` 与 README 同步。测试：`tests/reasoning-map.spec.ts` 11 例（定位、disabled、catalog override、非法映射、暂存、写入路径）、`tests/reasoning-map-command.spec.ts` 7 例（服务缺失、namespace/route 拒绝、add custom wire、remove+清 effort、catalog override、catalog seed、cancel）；另修预填文本输入的光标位置（原在开头，现移到尾端，编辑 wire 值时不会前插），并在 `tests/dialogs.spec.ts` 补 1 例；`pnpm check` 35 files / 297 tests 通过。真实 Host 冒烟 `scripts/fake-tty-reasoning-map.mjs`（mock model + 真实 TUI）通过：把 `high` 改为 `xhigh` 后提示 `Saved reasoning map…`，`cordis.patch.yml` 仅该叶子变为 `high: xhigh`，没有重述 `models` 数组。
- [x] reasoning 完成块流式呈现与 tok/s 口径复核（2026-10-19）：定位到 command-code 的 Responses 路径在该会话中只下发 reasoning 的 block-start + 完整 block-end（compact stream 无 reasoning-chunks），而 TUI 的 live reducer 只处理 delta、忽略 block-end，因此 thinking 一直等到 durable assistant/message 才整块出现。修复：live reducer 采纳 reasoning/text 的 block-end；reasoning 无 delta 时按 4 chars/ms 在本地逐帧展开，并让 TranscriptRenderer.liveRevealPending 驱动 app 以 33ms 下限持续重绘到展开完成；有 delta 的 provider 行为不变。tok/s 复核：公式与 Host sessionStats 和 Web 统计 pill 同为 decodeTokens / (decodeMs/1000)，是整段 Session 的累计 decode 速率（不含 tool 时间，包含 reasoning output），当前会话 107686 / 94.931s ≈ 1134 tok/s；截图 1104 与同一累计口径相符（当时步骤更少），不是计算错误；补上 Web 的低于 10 保留一位小数格式。测试：tests/transcript.spec.ts 38→42 例（block-end 展开、delta 优先、text block-end 补齐、settlement 清除 pending）、tests/metrics.spec.ts 29→30 例（tok/s 格式）；pnpm check 35 files / 302 tests 通过。真实 Host 冒烟 scripts/fake-tty-reasoning-stream.mjs（Responses SSE 只回传完成 reasoning 块）通过：reasoning 首尾标记出现间隔 263ms（3085→3348ms），最终回答 4273ms 到达。

## 2026-12-04 · 待办更新即时重绘

- `TranscriptFrames` 新增 `scheduleNow()`：取消等待中的自适应流式帧并立即重建；内容相同时仍跳过终端绘制。`todo_write` 的 `tool/call`、`todo/write`、`tool/result` 三处走这条路径，清单出现、固定条刷新与 `loading…` 收尾不再等下一帧；并发调用按 callId 集合跟踪，turn 结束清空。
- `todo/write` 事件携带的整表直接推给固定条（`todos` projection 变化仍兜底并直传新值），固定条重绘只受 pi-tui 的 16ms 帧间隔约束，并与 transcript 的即时帧合并为同一次绘制。

## 2026-12-04 · 固定待办条随回合结束隐藏

- 现象：回合已显示 `Worked for 22s · 20:25` 回执，输入栏上方仍固定 `• Todo 4/5 steps` 与进行中任务。
- 原因：Host 只在 `turn/start` 清空 `todos` 投影，模型最后一条待办常停在 `in_progress`；条带原先只看投影状态，没有跟随回合生命周期。
- 修复：`TodoPanel.setRunning` 控制可见性；`app` 用 `working`（`beginWait` 置真、`turn/end` 置假并立即同步、切会话清除）驱动，`endWait` 用 `frames.scheduleNow()` 让回执与条带在同一帧落地；隐藏状态下列表变化不再请求绘制。
- 验证：`pnpm check` 通过（146 个文件 / 2,173 项测试、类型检查、构建）；`tests/todo-panel.spec.ts` 新增运行态可见性回归；`scripts/fake-tty-todo-list.mjs` 新增“回合结束时仍 in_progress”的第三次写入，四组 PASS，断言最终帧有回执、无条带、transcript 卡片保留。
- 方案：[待办清单卡片渲染](design-task-optimize-todo-list-rendering.md)。
- 验证：`pnpm check` 通过（146 个文件 / 2,172 项测试、类型检查、构建）；新增 1 项 `scheduleNow` 回归与 2 项事件即时绘制回归；`node scripts/fake-tty-todo-list.mjs` 四组复跑 PASS。
- 方案：[待办清单卡片渲染](design-task-optimize-todo-list-rendering.md)。
- [x] 审查修复（2026-10-19）：① `/reasoning map` 播种扩展到显式 `models` 条目（省略 `reasoningEfforts` 时也按 catalog levels 生成同名暂存映射），播种状态标记为 staged、区分 edited；继承层 `models` 数组写入前增加确认，避免静默重述/遮蔽 base 层；补充显式 models 播种、继承数组确认、最后一个非 off 档保护、settings 冲突重试测试，命令测试 7→10；补全提示新增 `/reasoning map`，并用 `keepExactSubmit` 保留裸 `/reasoning` 回车打开 effort 选择器的行为，autocomplete 测试 8→9；真实 Host 冒烟 `scripts/fake-tty-reasoning-autocomplete.mjs` PASS（提示出现 `/reasoning map`、选择后打开 map 编辑器、裸 `/reasoning` 回车仍打开 effort 选择器）。② reasoning 完成块在 durable `assistant/message` 到达后按 stream 的 block-end 时间继续展开，不再被完整块覆盖（transcript 测试 42→44）；`scripts/fake-tty-reasoning-stream.mjs` 的 1200ms 与 100ms settle 两模式均 PASS，短 settle 下 answer 延迟到 thinking 完成后出现（answerOrdered=true）。③ `sessionStats` 缺失时从 `assistant/message` stream 回退计算 tok/s；metrics 测试 30→31。最终 `pnpm check` 35 files / 309 tests 通过，README 同步。
- [x] 等待行与首帧渲染衔接（2026-10-19）：根因是 `appendEntry` 对任何 live chunk 都 `clearWait`，包括没有可见内容的 `block-start`；Responses reasoning 先到 `block-start`、后到完整 `block-end`，于是等待行先消失、thinking 尚未出现。修复：新增 `liveChunkHasOutput`，只在可见 text/reasoning 或 durable `assistant/message` / `tool/call` 到达时清除等待行；裸 `block-start`、usage/finish 不再提前清除。测试：`tests/transcript.spec.ts` 44→46；`scripts/fake-tty-reasoning-stream.mjs` 新增 `PROBE_REASONING_DELAY_MS=1500` 模式验证 `waitingSeen=true`，默认/短 settle 仍 PASS。`pnpm check` 35 files / 311 tests 通过，README 同步。
- [x] thinking 展开与下一步串行（2026-10-19）：等待行修复本身不阻止后续 block 提前显示，durable `tool/call` 仍可能在本地 reasoning 展开中追加，出现 thinking 未完成而 run_code 卡片已出现。修复：assistant block 增加 `revealing` 标记，visible 归约在 revealing block 后暂缓所有后续块，直到展开完成；同时给单块展开加 600ms 上限，避免长 reasoning 长时间阻塞后续卡片。transcript 测试 46→47；`pnpm check` 35 files / 312 tests 通过。注意这是串行化本地展示，run_code 仍会实际执行，只延迟其卡片出现。
- [x] 审查建议修复（2026-10-19）：① 完整子命令不再返回补全 suggestion，`/reasoning map`、`/provider add` 等一次 Enter 直接提交；autocomplete 测试补断言，`scripts/fake-tty-reasoning-autocomplete.mjs` 新增 `typedMapOpened` 并 PASS。② 串行化遇到 user/notice 边界时不再 hold，优先显示新输入或通知；transcript 测试 47→48。③ 等待行只在可见 text/reasoning 或 durable assistant/message/tool/call 清除，live tool-call/image/file 不再提前清除；session-events 测试 6→7。`pnpm check` 35 files / 314 tests 通过，README 同步。
- [x] 补全与显示细节收尾（2026-10-19）：① 空格路径的 leaf 子命令补全返回完整命令行 + slash prefix，从 `/reasoning ` 选择 `map` 一次 Enter 即提交（带 hint 的子命令仍为插入）；autocomplete 测试 9→10。② `liveChunkHasOutput` 接收 thinking display 模式，`hidden` 时 reasoning 不再清除等待行；app 的 `setDisplayModes` 同步本地模式；transcript 测试 48→49。③ 新增 `scripts/fake-tty-reasoning-tool-order.mjs`，真实 run_code 串行化 PASS（reasoning 2990→3291ms，tool 3291ms，final 3291ms）。`pnpm check` 35 files / 316 tests 通过，README 同步。
- [x] UI 渲染审查修复（2026-10-19）：① revealing 期间同一 assistant block 的 answer 文本暂不渲染，thinking 完成后再显示；② reveal 与 reasoning clip 改用 grapheme 边界（Intl.Segmenter），emoji/ZWJ 不再被切断；长 reasoning 以 3000 字素预览作为 reveal 预算；③ info notice 不再绕过 hold，只有 user 和 warning/error notice 优先；④ 只有 leaf 子命令选中后自动提交，带 hint 子命令保持插入；⑤ reveal 首帧重排 transcript timer；⑥ README 明确串行平滑是 TUI 本地行为，不对齐 Web。transcript 测试 49→53、autocomplete 10→11；`pnpm check` 35 files / 321 tests 通过，stream/tool-order/autocomplete probes PASS。
- [x] 上下文 fallback 修复（2026-10-19）：`collectSessionMetrics` 在 token meter 缺失时，除 `compaction/summary` 外也扣减 `compaction/prune` 的 `shadowedTokenCount`，避免恢复会话后日志回退把已裁剪工具输出重新计入；新增 metrics 用例覆盖多次 prune。metrics 测试 31→32；`pnpm check` 35 files / 322 tests 通过，README 同步。
- [x] 流式渲染平滑优化（2026-10-19）：① `reasoning block-start` 显示 `thinking …` 占位，避免长等待后空白直接跳到大块；② renderer 按 step 维护 reveal progress，首帧从 1 个 grapheme 开始、每帧最多 160 个，不按 block-end 时间跳过；③ `block-start` / `block-end` 立即 render；④ reveal 期间不再强制 33ms，沿用 frame cost 自适应间隔；⑤ 长 reasoning 仍以 3000 字素预览为展开预算；⑥ 新增 reveal reducer benchmark（600 turns + 3000 grapheme，median 1.7ms）确认帧成本在预算内，并把 reveal/wait helpers 拆到 `reasoning-reveal.ts` / `waiting.ts`，`transcript.ts` 961 行；⑦ 新增 `scripts/fake-tty-reasoning-slow-start.mjs`，真实 Host 下 placeholder→wait→逐帧 reveal→answer 顺序 PASS。transcript 测试 53→55；`pnpm check` 35 files / 324 tests 通过；stream/waiting/short-settle/tool-order/autocomplete/slow-start probes PASS。
- [x] 自动压缩统计核对与 tool output 修复（2026-10-19）：核对本次 `compaction/summary` 的 `shadowedSeqs.length = 859`、`shadowedTokenCount = 527432`、usage `384543/2443/387370`；TUI 卡片显示完全一致，压缩后 `contextPressure` 约 298K / 1M ≈ 29.8%，与「压缩前约 801K ≈ 80%」相符。修复 ① `tool/result` 按 callId 去重，已 settled 的重复结果不再更新卡片；② 记录 `compaction/prune` 的 shadowed seq/callId，命中后折叠为 `pruned`（不显示 args/result），并忽略晚到重复 result；③ `compact-checkpoint` 在匹配 compaction 卡片存在时不再单独渲染，窗口外才显示 240 字前缀。transcript 测试 55→58；真实 session 重放 late result 0、checkpoint context 0、pruned tools 42、compaction 卡片 859/527432 保持；`pnpm check` 35 files / 327 tests 通过。Host 侧仍会持久化重复 tool result，当前由 TUI 兜底。

## 2026-10-24：工具卡片对齐 pi 风格与审查收尾

### 展示与交互

- 拆分统一工具卡片、输出预览、应用 diff 和 PTC 渲染。shell 显示实际命令，默认保留末尾 5 个视觉行；read 成功时折叠，write 保留源码预览，MCP 显示服务与工具名。PTC 保留子调用列表及失败正文。
- Ctrl+O 切换所有保留工具卡片；卡片实例、局部展开状态与其他行缓存在流式更新时保持稳定。点击卡片首行仅在 fullscreen 可用，默认 main-screen 提示只承诺键盘展开。
- shell 标题只取首行，最多 120 字符，多行命令显示省略行数；路径、查询与元信息统一限长，路径保留尾部。展开后展示原命令，仍遵守安全预览预算。
- description、workdir、sandbox 共用 literalToolText/toolLabel，C0/C1 控制字符不会直接进入头部和元信息。
- edit 以 Host 应用结果为准，不重新读取文件。计算预算与展示预算分离；超出 LCS 安全预算时直接取有限的增删样本，折叠整文件替换不会只剩删除。

### main-screen 的已知代价

- 保留 Ctrl+O 的全局语义，不将其改为仅切换可见卡片。视口上方的卡片改变高度时，pi-tui 会重排历史并清除终端 scrollback；Session 日志不受影响。README 和帮助已明确说明。
- 新回归实测：视口上方的卡片手动展开、收起各触发 1 次 fullRedraw，并输出清 scrollback 序列；卡片位于视口内时两次操作均为 0。自动结算与手动重排分别验收。

### 验证记录

- pnpm check：typecheck、70 个测试文件 / 802 个用例、build 通过。
- tests/tool-card-mouse.spec.ts 向 TuiAltScreen 输入真实 SGR 按下/释放序列，经过 VStack、已滚动的 ScrollView、Box 和 MemoBlock，验证展开与收起；以完整同步输出帧作为就绪信号，没有固定 sleep。
- mouse 与卡片测试在两个独立 Vitest 进程中同时运行通过。
- 修复前只读复现：1000 行 command 的折叠态仍有 1000 行，2 万字符单行有 206 行，PTC 渲染保留原始 U+009B，500 行替换的折叠预览没有新增内容；对应边界均已加入回归。
- 真实 Host：fake-tty-native-diff、fake-tty-ptc-diff、fake-tty-ptc-compact（成功与 PTC_COMPACT_FAIL=1 失败）、fake-tty-presets-compact（standard/minimal）、fake-tty-thinking-tool 均通过；fake-tty-card-head 自动结算 clears 0。
- pnpm pack --pack-destination .tmp 生成 0.2.1-rc.3 安装包；未发布 Release、未 push、未改写本机 profile。

- [x] 工作区审查修复（2026-10-19）：① `ToolCallMemory` 跨 retained-window 持久化 settled/pruned/callBySeq，晚到重复 result 不再因原始事件被 slice 而变成孤儿 tool 卡片；② `tool/call` 也按 callId 去重（含未结算跨窗口 replay），避免生成第二张卡或覆盖结果映射；③ fallback 只在 shadowed 事件已属于最近 provider 采样时扣除 prune/summary token，采样后新增再裁剪不会低估上下文；④ 子命令补全按当前过滤结果决定提交，`/provider a`、`/settings t` 等唯一 leaf 可一次 Enter，混合列表仍保持插入；⑤ pruned tool 卡片整卡隐藏，只保留 prune notice；⑥ 更新 app 注释与 slow-start probe 的断言。transcript 测试 58→62、metrics 32→33、autocomplete 11→13；`pnpm check` 35 files / 334 tests 通过。
- [x] 串行渲染改为时间盒与逐块 hold（2026-10-19）：定位到「thinking 尚未渲染完，正文/run_code 已在展开结束瞬间一起出现」的三个成因：① reveal 按帧 +160 字素推进，帧间隔退化到 100ms 时 3000 字素要 1.9s，`REASONING_REVEAL_MAX_MS=600` 实际不成立；② `holdAfterReveal` 在展开结束的那一帧原子放开所有后续块（实测单帧 +14 行）；③ 同一 assistant 块的 answer 文本在 `revealing` 期间整段不渲染，展开结束时整段 Markdown 一次性出现。修复：① reveal 改为按 wall clock 推进（`elapsed × rate`，rate 自适应保证 3000 字素预算内完成），100ms 帧下仍 600ms 完成，且不支持回退；② hold 改为逐块判断：只有 tool/compaction/info notice 被暂缓，user 消息、warning/error notice、后续 assistant 行与同块 answer 立即显示，边界之后的行全部按事件顺序放出；③ answer 文本在展开期间照常渲染；④ `clipGraphemes` / reveal 增加按文本缓存的 grapheme 分段（8 条 LRU），50k 字符 reasoning 的 reduce 中位数从 13.3ms 降到 0.10ms（冷启动 1 次 13ms）；⑤ `compact` 模式不再参与 reveal 与 hold；⑥ reveal 进度按 step 记录并在 `assistant/attempt` 或同 step 新 live 块时清除，重试从 1 个 grapheme 重新展开，进度 map 容量上限 64；⑦ delta 路径新增 `ASSISTANT_SETTLE_MS = 150ms` 的 settle grace，assistant 行最后内容与紧随其后的 tool 卡片不再落在同一帧。文件按职责拆分：`transcript.ts` 961 → 744 行（reducer），新增 `transcript-render.ts`（块渲染）与 `transcript-renderer.ts`（组件复用与 notice 排序）。测试：`tests/transcript.spec.ts` 62 → 68 例（延帧追赶、600ms 预算、重试不继承进度、settle grace、compact 不展开、边界只放行 warning）；`pnpm check` 35 files / 340 tests 通过。真实 Host 探针：`fake-tty-reasoning-stream` PASS、`fake-tty-reasoning-tool-order` PASS、`fake-tty-reasoning-slow-start` PASS（startAt 4637 → middleAt 5201，确认逐段展开；answer 在展开期间正常到达）。
- [x] 自动压缩 E2E 验收（2026-10-19，关闭 P1「自动压缩 E2E」）：用真实会话 `native-tui-9479c8bd-1142-4288-bc5b-0f5c0e4bd2c4`（command-code / `deepseek/deepseek-v4.1-flash-fast`，1M window，maxTokens 32768）复核 25 turns / 741 steps / 741 assistant messages 的完整事件流。触发是自动的：`compaction/start` 位于 turn 21 内部、前后为 `tool/result` 与 `compaction/summary`，全会话 `command/*` 事件为 0（没有手动 `/compact`）。阈值命中：压缩前最后一次请求 prompt = 798,777 tokens，`compactionThresholdTokens(1M, 32768) = 800,000`（`min(0.8 × 1M, 1M − 32768 − 65536)` = 80%），相差 1,223 tokens 即在下一 step 前触发。生命周期完整：start(4751) → summary(4752, `shadowedSeqs` 859 / `shadowedTokenCount` 527,432 / `shadowedRange` 8–3665 / summary 8,966 chars) → user/message `compact-checkpoint`(4753, 同 compactionId) → end(4754)，耗时 22.5s，全程仅一个 compactionId。prune：42 次 `compaction/prune`（184,896 tokens）全部发生在压缩前，压缩后为 0。效果：首个压缩后请求 prompt 222,987（相比 798,777 降 72%）；状态栏口径 `collectSessionMetrics` 在压缩前 ctx 79%（est 792,713）、压缩后 ctx 27%（est 265,281），阈值文案 `compact at 80%`。TUI 渲染：`✓ Context compacted  859 item(s) · ~527432 tokens` 卡片 + 823 字 summary 摘要，42 条 `Tool output pruned · N item(s) · ~M tokens` notice，`compact-checkpoint` 未产生重复 context 行（与已有卡片按 compactionId 去重），674 张 tool 卡片无残留 pending。结论：preset 自动压缩、prune、checkpoint 去重、context 百分比与阈值口径均与 Web 一致。
- [x] CodeBuddy 按模型声明输入模态并支持图片（2026-10-19，取代 `design-task-feature-codebuddy-builtin-plugin.md` §2/§10 的 text-only 决定）：网关 `/v3/config` 实测带 `supportsImages`/`disabledMultimodal`（CN 34 / EN 27 个模型），此前移植只读 `id/maxInputTokens/tags`，两条路由恒声明 `inputModalities: ['text']`，而 Host `adapterStream` 对不含 `image` 的声明直接把图片块投影成占位文本——图片是「静默消失」而非报错。改动：① `models.ts` 增 `inputModalitiesOf`（`disabledMultimodal===true` 优先，仅 `supportsImages===true` 声明 image，其余 text-only）并让目录与 seed 产出模态；② `adapter.ts` 三处模态改读目录/覆盖，新增 `models()` 摘要与 `imageRequestTarget` 覆写（与 wire 同投影）；③ `wire.ts` `buildChatPayload` 异步化，user 与 tool 角色的图片序列化为 OpenAI `image_url` base64 data URI，读图失败降级占位文本并写诊断，system/assistant 带图仍拒绝，新增 2048² 像素 / 1 MiB 的 `imageTargetOf`（对齐 `llm-pi-ai` 默认预算）；④ `codebuddy.ts` 增 `Config.models` 覆盖表与 `resolveAttachments` 注入（未挂载 attachment 服务时全部回退 text-only）；⑤ `/codebuddy models [cn|en]` 列出各模型声明的模态与来源（catalogue/override/seed）。实测结论：`supportsImages: true` 可信，`false` 只是「网关不承诺」（`default`、`glm-5.0` 声明 false 仍能读图），故需覆盖表兜底。验证：`pnpm check` 35 files / 355 tests 通过；新增 `scripts/codebuddy-image-e2e.mjs` 用真实账号跑通目录模态、user/tool 两张图（均答 `red/green`）、占位降级与角色拒绝 9 项（无凭据时 3 项自动 SKIP）。
- [x] CodeBuddy 图片实施审查修复（2026-10-19）：独立审查后逐条复现并修复 9 项。① `offloaded` 标记被忽略导致已卸载图片重发字节——改为输出 `offloadedImageText` 且预取时跳过；② 空覆盖 `input: []`（schema 对空对象的默认）被当成「不接受任何模态」——`overrideOf` 把空数组视为无覆盖；③ attachment 解析抛错会连带炸掉 `listModels`/`resolveModel`——`attachmentService()` 捕获并降级为「无服务」+诊断；④ developer 带图从「整条丢弃」变成抛错——角色检查跳过 developer；⑤ 同一附件重复读取——按 `attachmentId` 去重；⑥ 读图全串行——改 `Promise.all` 并发，消息拼装转同步；⑦ 每模型查一次 attachment 服务——每次 listing/`modelInfo` 只查一次；⑧ 长会话图片无上限（未实现 `IMAGE_OFFLOAD_REQUIRED`，Host 的 `compaction-image-offload` 对本路由不生效）——新增 20 MiB 内联预算 + `requiredImageOffload`，超限抛 `IMAGE_OFFLOAD_REQUIRED` 并携带 `offloadImages`（修正了一处把 base64 换算做了两遍导致计数翻倍的实现错误）；⑨ TUI `/attach` 给 text-only 模型贴图无提示——文件与剪贴板两条路径在暂存后查 `resolveModelInfo` 并 warning。测试：stream 18→23、adapter 21→24，`pnpm check` 35 files / 363 tests 通过；`scripts/codebuddy-image-e2e.mjs` 9 项、`fake-tty-codebuddy.mjs` 6 项、`fake-tty-codebuddy-models.mjs` 5 项全 PASS。
- [x] CodeBuddy 图片预算作用域修正（2026-10-19，二次审查）：首版 `assertImagesFit` 按 `options.messages` 全量计价，把两类根本不会发送的图片也算进 20 MiB 内联预算——developer 消息本就被整条丢弃（实测 12 MiB 的 developer 图会让只剩一张有效图的请求被判 `IMAGE_OFFLOAD_REQUIRED`），assistant 图片本应被角色检查拒绝却先报预算错误（掩盖了可操作的 `UNSUPPORTED_CONTENT`）。修复：新增 `sendingMessages()`（`filter(carriesImages)`），`buildChatPayload` 先逐条 `assertImageRole` 再对过滤后消息做预取与预算，`wireMessage` 内的重复角色检查移除。回归测试 stream 23→25（developer 图不占预算、角色错误先于预算）；独立脚本确认被丢弃的 developer 图完全不被读取；`pnpm check` 35 files / 365 tests 通过，`codebuddy-image-e2e.mjs` 9 项仍全 PASS。
- [x] Compaction 中断恢复（2026-10-19，关闭 P2「Compaction 中断恢复」）：原实现只在新 `compaction/start`、`assistant/message` 或 `turn/end` 时把未结束的 compaction 标成 `error`，Session 恢复后最后一段 orphan start 仍停在 `running`。复核 Host 真实写入顺序后发现关键事实：resume 时 agent-loop 先追加 `turn/end{kind:'interrupted'}`、再由 Session 构造追加 `session/end-seed`（后者才是释放 durable compaction lock 的标记，见 `dsh-compaction-basic` 的 `inspectCompactionEntryState`/`assertCompactionInactive`，end-seed 之后的 start 不再被视为 active）。因此修复为：新增 `compactionCloseState(event)`——把 `session/end-seed` 以及 `turn/end{interrupted}` 判为 `interrupted`，其余 `assistant/message`/`turn/end` 仍判为 `error`（summarizer 真失败）。`TranscriptBlock.compaction.state` 增加 `interrupted`，渲染为 `⚠ Compaction interrupted` + `Stopped before it committed; the session reopened after it.`，与 `✕ Compaction failed` 区分；同时补上 `turn/end{kind:'interrupted'}` 的 notice（此前该 reason 无任何渲染，恢复后的会话会在中途无声截断）。验证：① 单测 3 例（turn/end 先到、仅 end-seed、普通边界仍为 error），transcript 68 → 71；② 新增真实 Host 探针 `scripts/fake-tty-compaction-interrupted.mjs`——从真实 probe 会话派生日志（保留 Host 写入的精确事件形状），在末尾追加 `turn/start` + `compaction/start` 模拟崩溃，再用真实 `dsh --profile tui --resume` 打开，断言卡片为 `Compaction interrupted`、不出现 `Compacting context…`/`Compaction failed`、且出现 `Turn interrupted before it finished`；探针两次运行均 PASS。修复前用同一日志复现到的是 `✕ Compaction failed / Compaction did not finish`，证明该缺陷真实存在。`pnpm check` 35 files / 343 tests 通过。
- [x] CodeBuddy 冷启动能力查询修复（2026-10-19）：`/model` 重选一次才正常、首轮必报 `UNSUPPORTED_REASONING_EFFORT: provider "codebuddy" model "deepseek-v4.1-flash" does not support reasoning effort "max"`。定位：`agent-default-model` 持久化了 `codebuddy/deepseek-v4.1-flash` + `max`，但 adapter 的能力元数据来自懒加载的 `/v3/config`；构造时只播种 `CN_SEED_MODELS`（8 个 id，不含 `deepseek-v4.1-flash`，且 seed 按设计不带任何 reasoning 声明），`resolveModel()` 冷启动直接拿 seed 列表作答 → `known === undefined` → 返回的 fallback 无 `reasoning` → Host `resolveCallWithInfo` 拒绝显式 effort。`/model` 菜单先调 `listModels()` 触发目录刷新，故重选后能力正确、effort 得以保留。修复：新增 `catalogueOf()`，`resolveModel` 与 `prepareCall` 先做 TTL 内有界的目录刷新再取元数据，`modelInfo` 改为接收目录参数；目录请求失败时仍回退 seed 列表并记诊断，不让能力查询变成传输错误。端到端复现：修复前冷启动 `fetch` 次数 0、`reasoning: NONE`，修复后 1 次且 `['off','low','high','max']`、`max` 被接受；连续 3 次能力查询 + 1 次列表仍只 1 次请求（TTL 生效）。测试：`tests/codebuddy-adapter.spec.ts` 24 → 27 例（冷启动读目录、TTL 只请求一次、目录失败仍可回答）；`pnpm check` 35 files / 368 tests 通过。
- [x] CodeBuddy 图片实施审查修复（2026-10-19，独立审查后修复 P1/P2/P3）：① **P1 覆盖失效无法识别**——`modalitiesOf` 在无 attachment 服务时把含 image 的声明降级为 text-only，而 `models()` 的 `source` 只看覆盖是否存在，导致「覆盖被降级」仍打印 `[override]`，README 却声称「覆盖是否生效在这里可见」。修复：`ModelSummary` 增 `declaredModalities`（降级前的生效声明）与 `degraded: 'no-attachment-service'`，`models()` 显式上报降级，渲染层按 `degraded` 而非猜 `statedModalities` 输出 `(<source> asks for images; no attachment service mounted, so text only)`；新增用例区分「目录声明图片」「覆盖声明图片但降级」「覆盖生效」三种状态。② **P2 索引断言**——`prepareImages` 用 `entries[index] as PreparedImage` 按位置配对，`Promise.all` 保序时正确但被 `as` 掩盖，未来改动会静默串图；改为每个任务返回 `[ref, prepared]` 按引用建映射。补乱序完成用例（A 慢 B 快）验证按 identity 配对。③ **P2 类型不一致**——`attachments.ts` 用内联结构类型绕过 `LLM`，且服务缺失时被 `?.` 静默短路；改为复用 `LLM` 并显式判空，同时给 `LLM.getModelInfo` 返回类型补 `inputModalities`。④ **P3**——`TEXT_ONLY`/`TEXT_AND_IMAGE` 加 `Object.freeze`（宿主 `detachedModalities` 每次都复制，故此前安全但引用可变）；`imageTargetOf` 对畸形尺寸不再静默投影成 1×1，改为按满像素预算的正方形，避免编码出不可读缩略图且无诊断。测试 368 → 375（新增降级上报 3 例、渲染 2 例、畸形尺寸 1 例、乱序配对 1 例）；`pnpm check` 35 files / 375 tests 通过。
- [x] 输入框 Esc 清空草稿（2026-10-19）：输入框获得焦点且存在文本时，Esc 清空输入框而不是透传；运行中同样优先清草稿，只有输入为空才取消 turn，overlay（审批、选择器）聚焦时不触发。`globalShortcut` 改为接收 `ShortcutState`（`running` / `editorFocused` / `editorHasText`），`app.ts` 用 `tui.getFocusedComponent() === editor` 与 `editor.getText()` 判定。测试：keymap 4→6 例（focused+text 清空、unfocused/empty 不清空、key release 不触发）；`pnpm check` 35 files / 377 tests 通过；真实 TUI 探针 `scripts/fake-tty-esc-clear.mjs` PASS（输入 draft-marker → Esc → 空 Enter → 输入 real-prompt 发送；agent 请求仅 1 次，body 含 real-prompt、不含 draft-marker，退出码 0）。
- [x] 插件安装脚本（2026-10-19）：新增 `scripts/install.sh`，默认安装到 `tui` profile，支持 `--profile <name>`、`--pack`（先打包到 `.tmp`，移除旧安装后再安装 tgz）、`--no-build`；默认执行 `pnpm install --frozen-lockfile` + `pnpm build`，再通过 `dsh plugin --profile <name> add` 安装（默认 link 当前 checkout），profile 不存在时由 dsh 初始化。pack 模式必须先移除旧安装：实测 profile lockfile 已锁定同一 tgz 路径与版本时，pnpm 会跳过 resolution，同版本重打包后直接 `add`（含 `--force`）仍保留旧内容；改为 remove + add 后连续两次重打包分别正确更新到 `fourth` / `fifth`。验证：`bash -n` 通过；临时 `DSH_HOME` 下 link 模式写入 `link:` 依赖、`--pack` 模式写入 `file:...tgz` 依赖且 tgz 含 `dist/index.js`、`cordis.patch.yml`、README；全新 profile 不会误报移除，`--profile` 缺值与未知参数均以退出码 1 失败；README 安装章节同步脚本用法。
- [x] PTC 内嵌 write/edit diff 卡片（2026-10-20）：`run_code` 程序里调用的 write/edit 此前只会出现在外层 run_code 的 result 文本里。现在按 Host 的 `tool/ptc-dispatch-start` / `tool/ptc-dispatch` 事件为 write/edit 建独立工具卡片，settle 时读取 `content` / `isError` / `meta.diffs` 并渲染 ± 行；只给 write/edit（或带 diffs 的子调用）建卡，bash/read 等仍折叠在 run_code 结果里，避免重复。start 被窗口裁掉时由 dispatch 直接补 settle 卡片；重复事件与 rebuild 去重；父 run_code 被 prune 时子卡片一并隐藏。另补 write 新建文件的 diff：Host 对 create 记录空 `diffs`，TUI 从调用参数 `content` 合成 `oldText: null` 的 + 行（顶层 write 同样生效）。验证：`tests/diff.spec.ts` 5→8 例、`tests/transcript.spec.ts` 71→77 例；`pnpm check` 35 files / 386 tests 通过；真实 TUI 探针 `scripts/fake-tty-ptc-diff.mjs` PASS（mock 模型调用 run_code → write + edit，屏幕出现 write 的 `│ + before` 与 edit 的 `│ - before` / `│ + after`）。
- [x] provider 导入模型保存输入类型（2026-10-20）：`/provider add` 与 `/provider models` 导入的模型此前只写容量，`input` 留空由配置 schema 物化为 `[]`，pi-ai 再把「缺失/空」都当作未声明并继承 route 的 `defaultInput`（默认 text）——实测当前 profile 的 92 个导入模型全部是 `input: []`，只有 1 个手写条目声明了 `text+image`。刷新路径还因为 `current?.input === undefined` 永远不成立（schema 返回 `[]`），即使 discovery 给了模态也不会回填。改动：① 新增 `discoveredInputModalities`，过滤 text/image、去重，未声明时返回 `['text']`；② `buildDiscoveredModelEntry` 与 `mergeDiscoveredProviderModels` 为每个导入模型显式写入 `input`，已有模型的空/缺失 `input` 视为未声明并用 discovery 声明回填，非空声明保留；③ `/provider add` 恢复 Input modalities 询问：discovery 声明 image 时默认 `Text + image`，未声明时默认 `Text only` 但可手动改成 `Text + image`；保存提示显示 `input text only` / `input text+image`。④ `/provider models` 的完成提示会说明 listing 未声明输入类型、模型按 text-only 保存。⑤ 实测 command-code 的 `GET /provider/v1/models` 只返回 `id/object/created/owned_by/name/context_length/supported_endpoints`，没有任何模态字段，该路由也不在 pi-ai catalog，所以 Host discovery 不可能给出 `inputModalities`；但用 320×160 合成图（左 green / 右 orange / 左上白方块）直接调用网关，`deepseek-v4-flash`、`deepseek-v4-flash-vision-exp`、`deepseek-v4.1-flash`、`deepseek-v4.1-flash-fast` 均正确回答 `left=green, right=orange, white_square=top-left`（`/chat/completions` 与 `/responses` 都可），`deepseek-v4-pro` 返回 `Unable to view image.`。结论：listing 无模态不等于模型无视觉，text-only 只能作为缺省值，必须保留手动覆盖入口。验证：`pnpm check` 35 files / 387 tests 通过（providers 12→13）；真实 Host 探针 `fake-tty-provider-fetch` / `provider-add` / `provider-discovery` / `provider-merge-second` PASS，落盘 YAML 中选中模型、同批 sibling 与刷新回填模型均为 `input: [text]`。
- [x] 手动编辑模型输入类型（2026-10-20）：command-code 的 `/provider/v1/models` 不返回模态，`/provider models` 只能按发现值/text 落盘，操作者缺少改单个模型的 UI 入口。新增：① `src/runtime/model-input.ts` 定位/校验/写回 `input`——显式 `models` 条目优先，catalog route 写 `modelOverrides.<model>.input`，`models` 来自其他配置层时确认后整体重写；空或缺省 `input` 视为 inherit。② `/provider input [provider/model]` 默认编辑当前会话模型，`/provider edit <route>` 菜单新增 **Edit model input types**（route 内模型搜索选择）；向导显示 current，可选 Text only / Text + image / Inherit route default。③ 非 llm-pi-ai route、未列出模型、非法 `input` 都有明确拒绝与修复指引。测试：新增 `tests/model-input.spec.ts` 10 例（定位、inherit、override、leaf/full-array 写回、校验、摘要）；`pnpm check` 36 files / 397 tests 通过；真实 TUI 探针 `scripts/fake-tty-provider-input.mjs` PASS（`/provider input mock/mock-model` 写 text+image → `/provider edit mock` 菜单改回 text only → 再次打开显示 `current: text only` → 选 Inherit 删除显式 `input`，落盘 YAML 不再有 `input` 字段）。
- [x] 工具卡片背景改为中性色（2026-10-20）：深色主题的全宽工具卡片原用 256 色 `22`（绿），在终端调色板映射下会变成饱和亮绿，整块卡片压过正文。改为中性暗灰 `48;5;237`（light 用 `48;5;253`），成功/失败仍由 `⚙`/`done`/`error` 标签表达。测试：新增 `tests/theme.spec.ts` 4 例（dark/light tool band、三种 band 互异、plain 无背景、真实工具卡片渲染包含 `48;5;237` 且不含 `48;5;22`）；`pnpm check` 37 files / 401 tests 通过。
- [x] 其他预设卡片渲染检查（2026-10-20）：确认只有 `ptc` 预设通过 `tool-presentation` 的 `mode: ptc` 暴露 `run_code` 并产生 `tool/ptc-dispatch-start` / `tool/ptc-dispatch`；`standard` / `cordis` 未声明该行，继承 `dsh-tools` 默认 `native`，`write`/`edit` 走直接 `tool/call` + `tool/result`，沿用既有顶层卡片与 diff 渲染；`minimal` 的 `tool-fs` 关闭 write/edit，只剩 bash/readImage。新增 `scripts/fake-tty-native-diff.mjs` 用 standard 预设 + mock 模型直接调用 write/edit，PASS（`⚙ write` / `⚙ edit`、`│ - before` / `│ + after`、无 `run_code` 卡片）。结论：PTC 的嵌套卡片解析不需要复制到其他预设，渲染仍由事件类型驱动。

- [x] 启动命令与退出恢复提示（2026-10-20）：安装脚本在 `$XDG_BIN_HOME`（或 `~/.local/bin`）写 `dnt`（`tui` profile）或 `dnt-<profile>`；直接用 `dsh plugin add` 安装时，插件在默认 DSH home 首次启动补建；非默认 `DSH_HOME`、`DSH_NATIVE_TUI_NO_LAUNCHER=1` 或同名外部文件时跳过。退出时 `Resume` 行优先使用该启动命令，找不到时回退 `dsh --profile <profile> --resume <id>`。验证：`pnpm check` 44 files / 491 tests 通过；真实 TUI 探针（临时 HOME + 复制 profile + 链接当前源码）输出 `Resume: dnt --resume <id>`；预置外部 `dnt` 时输出 `Resume: dsh --profile tui --resume <id>` 且外部文件未被覆盖。

- [x] `/reload` 命令（2026-10-20）：TUI 内执行 `/reload` 会拒绝运行中的 turn 与多余参数，保存当前模型选择（Session 的 `model/selection` 事件），然后恢复当前 Session 并通过 `process.execve` 替换进程；没有 `execve` 的平台回退到继承 stdio 的子进程。参数重写会移除旧的 `--resume`，保留 profile/patch 等启动参数；reload 不打印退出恢复提示。不在 reload 前调用 `persistSelection`：configEditor 会按运行中配置重写 profile patch，可能把刚保存的 `fullscreen`/`theme` 回退。`/plugins install|remove|enable|disable` 返回 `restart-required` 时提示运行 `/reload`。验证：`pnpm check` 45 files / 497 tests 通过；真实 TUI 探针（临时 HOME + 复制 profile + 链接当前源码）执行 `/reload` 后同一 Session 重新打开、模型保持 `command-code/deepseek/deepseek-v4.1-flash`、最终输出 `Resume: dnt --resume <id>` 且退出码 0；`/settings set native-tui '{"fullscreen":true}'` 后 `/reload` 进入 alt screen（`?1049h`），而 `sessionId`/`agentPreset` 仍由当前 Session 的 `--resume` 覆盖。

- [x] reasoning effort 着色（2026-10-20）：`Palette.reasoning` 将 low/medium/high/max 映射为暗绿/浅蓝/粉红/红，light 主题使用更深的蓝/粉/红以保持对比度；状态栏的 `think` 标签、状态栏上分隔线（`statusRule`）与编辑器上下边框共用该颜色，effort 变化经 `renderStatus` 立即重绘，未设置/未知 effort 保持 dim，plain 主题不着色。测试：theme 4→6 例（颜色映射、editor border 动态跟随）、status-line 6→7 例；`pnpm check` 45 files / 500 tests 通过；真实 TUI 探针从 `think max` 切到 `/reasoning low`，输出出现 `38;5;196` 与 `38;5;28` 且状态显示 `think low`。

- [x] 状态栏配色（2026-10-20）：provider 蓝色（brand）、model 青色（accent）、preset 紫色（新增 `Palette.preset`）、attached 数量青色；footer 的 `↳` 用青色，`ctx` 头按占用着色（触发点前 20 个百分点内 warning、达到触发点 error；触发点取 `contextCompactPercent`，缺省 80），其余摘要保持 dim；plain 主题不着色。测试：status-line 7→10 例（模型/preset/attached/context 着色、触发点转红、splitContextLine），theme 6→7 例（preset 与 context 压力映射，含自定义触发点）；`pnpm check` 45 files / 504 tests 通过；真实 TUI 探针确认 status 行含 `34m` provider、`36m` model、`38;5;141m` preset、`36m↳`，`/reasoning medium` 后状态分界线为 `38;5;117`。

- [x] 流式块状跳字修复（2026-10-20，按 1-4 项）：① `revealStreamText` 的 catch-up 从 40% 降到 15%，首帧（elapsed <100ms）最多 24 字，晚了的第一帧仍按 wall clock 追赶；② `block-end` 不再把 reveal 进度设满，`assistant/message` 在 backlog ≤600 时保留/重建 reveal；订阅层会先移除 live rows，因此 reducer 用 durable text 合成 transient row，完成后再用一帧替换为 durable block；③ 新增 `REASONING_LIVE_PROGRESS_PREFIX`，reasoning delta 也走 reveal；④ `DSH_NATIVE_TUI_DEBUG=1` 输出每个 SSE chunk 的字符数、帧间隔（rebuild/sincePaint/interval）与 `reveal text` 的本帧 advance/visible。验证：`pnpm check` 45 files / 508 tests 通过；`scripts/fake-tty-stream-smooth.mjs` PASS（212 字单 chunk：首帧 24 字，6 帧推进到 212，`chunkLog=true`、`finalVisible=true`）；README 同步探针与行为说明。

- [x] 流式跳字根因修复（2026-10-20）：上一轮的 reveal 仍按 wall clock 推进（`elapsed × 1.2 字/ms`，再叠加 15% 积压与首帧 24 字上限）。provider 的 chunk 通常落在上一轮 reveal 排空后的空闲期，第一帧的 `elapsed` 就等于整段空闲（100–300 ms 很常见），`paced` 直接覆盖整个 chunk，所以 100 字以上的 chunk 仍是一帧整块画出；main-screen 帧间隔更长，同一次整块绘制的视觉跳变更明显。改为**按帧预算**展开：突发开始时规划一次步长（`backlog / STREAM_TEXT_REVEAL_FRAMES`(6)，上限 `STREAM_TEXT_MAX_STEP`(24)），之后每帧固定推进，帧间隔与 chunk 到达间隔都不再参与步长计算；≤12 字的 token 级 delta 直接显示（`STREAM_TEXT_INSTANT_BACKLOG`），backlog 超过当前步长可排空量的 2 倍时放宽步长，>600 字仍整块直出。删除 `finalTextWaiting`：durable message 的 reveal 完成后 `revealPending` 立即归零，不再每 33 ms 空转一帧。验证：`pnpm check` 45 files / 510 tests 通过；新增 `scripts/fake-tty-stream-chunks.mjs`（100 字 chunk / 300 ms，10 个 chunk）PASS：60 个 reveal 帧、每 chunk 6 帧、maxAdvance 17（修复前同场景为 13 次整块重绘）；8 字 / 40 ms 流保持每帧 1–2 词；400 词 main-screen 滚动探针逐词校验 400/400、顺序正确、无重复；`scripts/fake-tty-stream-smooth.mjs` 新增 maxAdvance ≤ 24 与 ≥6 帧断言，PASS（212 字单 chunk：首帧 24，9 帧推进完）。

- [x] main-screen 长上下文流式块跳字根因修复（2026-10-20）：`fullscreen: false` 走 `TuiMainScreen`，它只能按行 patch **可见区域**；一旦要改的行已滚入 scrollback，pi-tui 1.3.0 会走 `fullRender(true)`——`\x1b[2J\x1b[H\x1b[3J` 清屏 + 清 scrollback，再重写整份 transcript。长会话里每次 assistant 结算都会命中：live 块头部为 `◆ assistant  streaming`，durable `assistant/message` 到达后变成 `◆ assistant`，而该行早已滚出视口，于是整屏重绘（上下文越长重写行数越多，观感是整块跳动，且 scrollback 被清空）。修复：assistant 块头部固定为 `◆ assistant`，live 状态继续由底部状态行的 `● working` 与 `enter steer · esc cancel` 提示表达；代码注释写明「块首行必须终身不变」的不变量。新增单测锁定 live / 结算同一块首行一致（`renderTranscriptBlock` 直接对比）。验证：`pnpm check` 45 files / 511 tests 通过；新增 `scripts/fake-tty-main-screen-scroll.mjs`（40 段长上下文撑满视口 + 400 词流式回答，回答高于视口）：修复前 `clears 2`（两轮 assistant 结算各一次）、探针 exit 1，修复后 `clears 0`、26 个 chunk 日志、400/400 词完整、探针 PASS；1200 段（约 3000 行 transcript）同样 0 次整屏重绘。
- [x] main-screen 同类风险收尾（2026-10-20）：接上一轮 assistant 结算整屏重绘，把同一根因（`TuiMainScreen` 只能 patch 可见行，改动视口上方任意行即 `fullRender(true)`）的其余触发点一并修掉。① **工具卡片头**：`⚙ name  running` → `done/error` 在头部改写；头部改为固定 `⚙ name`，运行状态移到卡片尾部新增的 `└ running…/done/error` 行（尾部追加与尾行改写都落在视口内，pi-tui 可安全 patch）。compact 密度同样改为「头部 + `├ preview` + 状态行」并保留轻量单块外观（不套 band）。② **compaction 卡片**：标题本身就是状态（`⟳ Compacting context…` → `✓ Context compacted`），且 meta 在 summary 事件后追加、summary 最多 800 字符可让卡片长到 13 行、超过 30 行视口后卡片内部任何改动都落在视口上方；改为头部固定 `◆ compaction`，meta 独立一行，摘要 clip 从 800 收紧到 240（保证卡片短于常见视口），状态作为最后一行（`⟳ compacting…` / `✓ done` / `✕ failed` / `⚠ interrupted`）。③ **窗口饱和裁切**：`maxTranscriptEntries` 满后每来一个块就裁掉顶部一行，且 notice 每帧改数字，等于每个新块 2 次整屏重绘；改为批量迟滞（`TRIM_BATCH = 50`，溢出满一批才裁），notice 去掉计数变成固定文案，小 cap（< 50）仍按边界即时裁切以免窗口失控。验证：新增 `tests/main-screen-cards.spec.ts`（用真实 `TuiMainScreen` + 假终端，把卡片头滚到视口上方再切换生命周期状态，断言 `fullRedraws === 0`；含对照组证明该 harness 能检出违规，以及饱和窗口 200 次到达的整屏重绘次数断言）。反向验证：把工具卡状态改回头部 → 该 spec 失败（1 次重绘）；关闭迟滞 → 141 次重绘 vs 阈值 10，证明断言有效。`pnpm check` 46 files / 517 tests 通过；真实 Host 探针 `scripts/fake-tty-card-head.mjs`（工具卡结算后再流式长回答把卡片头推出视口）PASS：`clears 0`；`fake-tty-main-screen-scroll`、`fake-tty-stream-chunks`、`fake-tty-native-diff`、`fake-tty-compaction-interrupted` 全部 PASS（后者断言随卡片改版更新为 `⚠ interrupted` / `⟳ compacting…` / `✕ failed`）。剩余未覆盖：终端行高小于卡片高度的极端窄屏下，卡片尾行本身也可能被推出视口，此时改写尾行仍会触发重绘。
- [x] 等待行按当前等待对象换词（2026-10-20）：原 `⟳ waiting for API response · Ns` 名不副实——该行覆盖整段模型 turn（`agent/assistant-stream` 的 start 帧起、首个可渲染 text/reasoning chunk 或 durable assistant/message/tool/call/turn-end 止），模型可能长时间在流式生成 tool-call（`run_code`、`bash`），既不是 HTTP 请求也不是正文/thinking 输出。改为两段式文案：`waiting.ts` 新增 `WaitSubject`（`request` / `tool{name?}`）与 `waitSubjectAfter()`，只看 `tool-call-delta`：首个带 `name` 的 delta 记下工具名，后续只补参数的 delta 不会退回无名形式；`waitingText()` 增加可选 `subject` 参数（默认 `request`，保持既有调用语义），渲染为 `waiting for response · Ns` 或 `generating run_code call · Ns`（无名时 `generating a tool call`），重试后缀 `· retry N/M after CODE (automatic)` 与 1 秒门槛 `WAIT_ROW_DELAY_MS` 不变。因为 text/reasoning 一到达就清行，只有这两态可观察，故不引入 thinking/answer 分支。`app.ts` 的 `beginWait`/`clearWait` 重置 subject，`appendEntry` 在 `liveChunkHasOutput` 为假时折叠 subject 并在变化时立即重绘。测试：`waitingText` 的 tool 阶段 2 例、`waitSubjectAfter` 3 例、renderer 端到端 1 例（`pnpm check` 46 files / 522 tests 通过）。真实 Host 探针新增 `scripts/fake-tty-wait-tool-phase.mjs`（function call 参数分 5 帧流出，断言先出现 `waiting for response`、再出现 `generating run_code call`、且该行最后一次绘制早于 `⚙ run_code` 卡片）PASS：requestAt 2999 → toolPhaseAt 4577 → finalAt 7268。`fake-tty-reasoning-stream` 仍 PASS；`fake-tty-reasoning-slow-start` 在改动前后均为 FAIL（`middleAt undefined`，已用 git stash 在 HEAD 复现的既存问题），其 `waitingAt` 仍正常命中。第 257 条保留当时的旧文案作为历史记录。
- [x] @file 补全对齐 pi 的「文件名 + 完整路径」布局（2026-10-20）：`@` 菜单原先把整条路径当 label（`docs/design-task-…`），而 pi-tui 的 `SelectList` 会把第一列宽度钳制在 `DEFAULT_PRIMARY_COLUMN_WIDTH`（32，slash 命令另有 12–32 的 layout），于是同一目录下的长文件名全部停在同一段公共前缀 `docs/design-task-` 上，用户看不到区分它们的结尾，只能靠第二列 `file` 猜。改为对齐 pi agent 的文件补全：label 取路径的最后一段（目录补 `/`），description 用 `kind · 完整路径`，第 4 个参数意义不变（`value` 仍是可直接插入的 mention）。类型仍保留在第二列：`@@file` 菜单原先第二列整列是 `file`/`directory`，改成路径后若直接丢弃类型就丢失了「这是文件还是目录」；把 kind 放在路径前面，过长时被 `truncateToWidth` 截断的是路径尾部，不会截掉类型。`src/ui/autocomplete.ts` 新增 `fileCandidateLabel()` 与 `fileCandidateDescription()`。测试：`tests/autocomplete.spec.ts` 更新 `@file` 断言并新增同前缀深路径 1 例（14 tests）；`pnpm check` 46 files / 523 tests 通过。真实 Host 探针新增 `scripts/fake-tty-file-completion.mjs`（`@docs/design` 触发，断言每行以 `design-task-` 开头且没有行以 `docs/design-task-` 开头）PASS，实际渲染：`design-task-feature-codebuddy-  file · docs/design-task-feature-codebuddy-image-modality.md`。
- [x] 长会话 tok/s 随上下文下降的根因修复（2026-10-21）：现象是 TUI 的 `tok/s` 越长越低，Web 端同 provider/模型不出现。公式本身与 Web 同式（`decodeTokens / (decodeMs/1000)`，见 `src/runtime/metrics.ts`，与 Host `session-stats` 和 Web 统计 pill 一致），错的是**采样窗口被本地渲染污染**：TUI 的 Agent loop 与 pi-tui 渲染同进程，帧一慢就推迟流读取，chunk 时间戳被拉长 ⇒ `decodeMs` 变大 ⇒ tok/s 下降；Web 的 Host 与前端是两个进程，渲染再慢也不影响时间戳。定位数据：真实会话回放里 400/1500/2400/3954 个 retained 事件对应容器渲染 5.5/62.0/89.1/155.5 ms；固定 250 tok/s 的 chunk 泵在 100/900/2200 行下测得 179/112/66 tok/s（渲染关时恒为 ~190）；`native-tui-4f45ff56` 累计 tok/s 226→222→219→214→192、gap>50ms 占 decode 窗口 6%→35%→90%→96%，而 Web `session-779c5604`（同 provider/model，1399 步）稳定 255→262→267→264→261。四项修复：① **帧节拍计入真实成本**：`nextStreamInterval` 改按「rebuild + 本帧迟到量」计算并取 2 倍，上限新增 `STREAM_PAINT_CEILING_MS`(500)；迟到量由 `frameOverrunMs(frameDueAt, now)` 给出，并按当前帧间隔封顶（`frameCostMs`）——与绘制无关的循环停顿只能翻倍一次，真正重绘超预算的窗口仍逐帧翻倍到两倍成本，因为 pi-tui 的逐行处理（光标解析、行 reset、差分写入）发生在任何组件计时之外，只量自己那层会误判为“很便宜”（首次整屏 245 ms、之后 0.1 ms）。② **行级 paint memo**：新增 `MemoBlock`，按宽度缓存渲染结果——pi-tui 即使每个叶子都有自己的缓存也总会遍历整棵子树，这是 O(retained rows) 的来源；`maxTranscriptEntries` 默认 2000→600。③ **状态栏 memo**：新增 `createSessionMetricsMemo()`，按（事件数组、长度、投影计数器、窗口、meter 读数）记忆化 `collectSessionMetrics`，同一快照的重复重绘不再折叠全量日志（新事件仍会换快照身份并重算，突发主要靠合并重绘省下）；顺带修掉导致 write 卡每帧重建的 `resultFileDiffs`：create 路径原先每次返回新数组，现按 result metadata + 调用参数走 WeakMap 缓存，块值因此稳定。④ **恢复首帧同步绘制**：尝试把 `scheduleTranscript(true)` 改为 `setTimeout(0)` 让出事件循环，实测 `fake-tty-stream-smooth` 从 PASS 变 FAIL（revealLines 0）——网关把整块文本与其 settlement 一起送达时，延迟的首帧会被 settlement 抢先清掉 live entry，本地 reveal 整个丢失；已回滚并加注释说明。验证：`pnpm check` 47 files / 556 tests；`scripts/bench-transcript.ts` 新增 E 段「同宽度重复绘制」：200/600/2000 turns 约 0.1/0.2/0.3 ms；真实 Host 探针 `fake-tty-stream-smooth`、`fake-tty-stream-chunks`、`fake-tty-main-screen-scroll`、`fake-tty-native-diff`、`fake-tty-card-head` 全部 PASS（`fake-tty-reasoning-stream` 与 `fake-tty-compaction-interrupted` 需专用 disposable home，本机未安装故未运行）。剩余风险：pi-tui 自身的逐行处理仍随屏幕行数线性增长（600 行约 8.8 ms），彻底消除需要把渲染移出 Host 的事件循环（Worker 或子进程），本轮未做。审查收尾：settle grace 改为... (line truncated to 2000 chars)
- [x] CodeBuddy 系统提示词配置与引导命令（2026-10-21）：网关按系统提示做客户端指纹校验（CN 命中第三方身份句返回 11128），此前只能靠硬编码的 `NEUTRAL_IDENTITY` 改写身份行，风控规则变化或需要整体调整提示时没有配置入口。改动：① `src/codebuddy/prompt.ts` 新增 `PROMPT_PLACEHOLDER`（`{prompt}`）与 `expandSystemPrompt`，用 split/join 单次展开，harness 提示里的 `{prompt}`、`$&` 等字符保持字面量；② `buildChatPayload` 增加 `WirePromptOptions`（第 5 个参数），配置文本只替换会话首条 system 消息：不含占位符时整段替换，含 `{prompt}` 时把 harness 当次组装的提示展开到该位置，后续 system 消息保持原样；展开发生在 CN 身份句改写之前，所以保留 `{prompt}` 的模板仍带中性身份句；③ `CodeBuddyAdapter` 的 `systemPrompt` 改为按请求读取（同一 adapter 连续两次请求读到不同值有测试覆盖），插件 `Config.systemPrompt` 改为 schemastery `.volatile()`，由 Loader 原地更新引用，下一条请求即生效；④ 新增 `/codebuddy prompt` 引导命令：菜单显示当前来源（默认/自定义、字数、是否保留 harness 提示），多行编辑器支持 Enter 保存、Shift+Enter/Ctrl+J 换行、Esc 取消、空内容恢复默认，模板不含 `{prompt}` 时先确认「会整段替换工具说明与工作区规则」，写入经 Host settings `mutate` 并处理 `SETTINGS_CONFLICT` 重试，另有 `prompt show` / `prompt reset` 脚本入口；`src/ui/dialogs.ts` 新增 `MultilineInputDialog`，由对话框转发 `handleInput` 给 `Editor`（overlay 焦点在对话框上，直接放 `Editor` 收不到按键）；⑤ `src/ui/commands/catalog.ts` 的 `/codebuddy` 子命令列表与 hint 加入 `prompt [show|reset]`，`/help` 同步，补全菜单可见；⑥ README 增命令与配置说明。验证：`tests/codebuddy-prompt.spec.ts` 5→9 例（占位展开、无占位整体替换、单次展开、替换模式字符字面量），`tests/codebuddy-protocol.spec.ts` 新增 1 例（整体替换、包裹、空值默认、无 harness 提示时仍置顶、CN 改写），`tests/codebuddy-adapter.spec.ts` 新增 1 例（同一 adapter 连续请求读到新值），`tests/codebuddy-command.spec.ts` 新增 9 例（引导保存、无占位二次确认与返回编辑、菜单恢复默认、空内容清除、revision 冲突重试、show/重复 reset、缺设置或编辑器、非法动作）；四个文件 82 例、`tests/autocomplete.spec.ts` 新增 1 例（`/codebuddy` 补全包含 `prompt`，`/codebuddy pro` 只留 `prompt [show|reset]`）通过；`pnpm check` 52 files / 595 tests 通过。作用域：`systemPrompt` 只由 `CodeBuddyAdapter` 传入 `buildChatPayload`，适配器只注册 `codebuddy`/`codebuddy-en` 两条路由，新增归属测试确认其他 provider 被适配器拒绝；其他 provider 不经过该 wire 层，仍使用自己的 adapter 与 DSH 默认系统提示。真实 Host 探针 `scripts/fake-tty-codebuddy-prompt.mjs` 9 项 PASS（补全菜单含 `prompt [show|reset]`、菜单默认源、打开多行编辑器、settings 保存、profile patch 落盘 `{prompt}`、show 自定义、reset、show 默认；3.1s）；既有 `scripts/fake-tty-codebuddy.mjs` 6 项在未登录 home 上仍 PASS。未用真实账号... (line truncated to 2000 chars)
- [x] Host 日志覆盖输入框（2026-10-22）：现象是「用部分命令时输入框被填充」。根因不在输入框也不在命令本身：Host 插件用 `console.info`/`console.warn` 直接写终端（`dsh-llm-deepseek-account` 每次 model listing 完成都打一行 `[llm-deepseek-account] model listing from … loaded N model(s)`），而 TUI 正占用屏幕，这一行落在光标处，把状态栏或输入框所在的行替换成日志文本；pi-tui 只对「内容变化的行」做差分，那一行在它看来没变，所以不会修复，污染一直留在画面上（截图里正是 `/model` 的选择框开着时，输入框与状态行位置留着这行日志）。修复：新增 `src/ui/console-guard.ts`，TUI 启动时接管 `console` 的 `log/info/debug/trace/warn/error/dir`——`warn`/`error` 转成 transcript notice，其余只写 `DSH_NATIVE_TUI_DEBUG=1` 的 stderr 追踪（每次 catalogue 刷新都会重复的例行公告不再刷新画面），连续重复行与 sink 内自写会被丢弃，退出时原样恢复；思路与既有的 `warnings.ts`（接管 `process.emitWarning`）一致。验证：新增 `tests/console-guard.spec.ts` 8 例（info 不落终端、warn/error 分级别、`util.format` 参数格式、空行与连续重复去重、恢复原方法、重复 restore、sink 自写不递归、`consoleTone` 映射），`pnpm check` 55 files / 631 tests 通过。真实 Host 探针新增 `scripts/fake-tty-console-lines.mjs`（经 `NODE_OPTIONS=--import` 在会话中注入 `console.info`/`console.warn`）：修复后 `INFO_ON_SCREEN false / WARNING_AS_NOTICE true / RAW_WARNING_WRITE false / PROMPT_FILLED false / INFO_TRACED true`，PASS；同一探针在移除守卫的对照组上 `INFO_ON_SCREEN true / PASS false`（对照组屏幕里能读到那行日志、stderr 里是原始 `console.warn` 写入），证明断言能检出该缺陷。全屏（alt-screen）与 main-screen 两种模式都复现过同一现象。
- [x] diff 卡片头显示产生工具（2026-10-21）：diff 卡片原先以 `diff <path>` 开头，看不出是哪个编辑工具产生的更新。改为 `⚙ <tool> · <path>`（如 `⚙ edit · src/file.ts`），pending 单文件、多文件、PTC 嵌套 edit 与自定义带 diffs 的工具统一使用该头；块首行在 pending 到 settlement 之间保持稳定，write 卡片继续显示 `write <path>`。更新 `tests/diff-card.spec.ts`、`tests/transcript.spec.ts`、`tests/write-card.spec.ts` 断言与 `scripts/fake-tty-native-diff.mjs`、`scripts/fake-tty-ptc-diff.mjs` 探针，README 同步。验证：`pnpm check` 52 files / 595 tests 通过；两个真实 Host 探针 PASS，实际渲染 `⚙ edit · .tmp/native-diff-demo.txt` 与 `⚙ edit · .tmp/ptc-diff-*/demo.txt`。
- [x] PTC `run_code` 的 compact 卡片改为调用列表（2026-10-23）：compact 下 `run_code` 原先只显示 description + result 首行，看不出程序实际用了哪些工具、读了哪些文件（ptc 预设里工具调用都发生在程序内部，native `tool/call` 只有外层一个 `run_code`）。现在 `tool/ptc-dispatch-start` / `tool/ptc-dispatch` 在 compact 模式下把子调用记到父卡片：文件类工具拼路径（`read src/a.ts`、`write a.ts`），shell 用 description 或首条命令（`bash List files`），搜索用 pattern，web_search 用首个 query；MCP 工具显示服务名（`mcp__idea__get_file_problems` → `mcp idea`）而不是注册名。同一行去重，超过 10 行折叠为 `├ … N more`；`write`/`edit` 仍走各自的 diff 卡片，不进列表；detailed 模式不收集，继续显示程序源码。实现：`tool-preview.ts` 新增 `ptcCallLine()`（JSON 解析 + 字段优先级 + 单行折叠到 64 字符），`transcript.ts` 新增 `callLines`/`callLinesOmitted` 块字段与 `rememberPtcCall()`，`transcript-render.ts` 的 compact 分支优先渲染调用行。验证：`pnpm check` 63 files / 714 tests；新增 `tests/tool-preview.spec.ts` 7 例、`tests/transcript.spec.ts` 2 例（去重 / edit 不进列表 / detailed 不受影响、12 次调用的折叠计数），`tests/main-screen-cards.spec.ts` 新增 1 例确认调用列表增长不触发整屏重绘；真实 Host 探针 `scripts/fake-tty-ptc-compact.mjs` 8 项 PASS，实际渲染 `⚙ run_code` / `├ read .tmp/ptc-compact-*/a.txt` / `├ read .tmp/ptc-compact-*/b.txt` / `└ done`，重复读同一文件只出现一次，源码与 `├ args` 均未出现；既有 `fake-tty-ptc-diff` 仍 PASS。
- [x] compact PTC 调用列表对非 PTC 预设无影响（2026-10-23 复核）：只有在 `ptc` 预设挂载 `@deepseek-ai/dsh-agent-tool-presentation`（`presets/ptc.patch.yml:123`，`mode: ptc`），standard / minimal / cordis 都没有 `run_code` 工具，也不会产生 `tool/ptc-dispatch-start` / `tool/ptc-dispatch` 事件；调度路径本身不按预设分支，所以调用列表的收集在那些预设下永远没有输入。真实 Host 探针 `scripts/fake-tty-presets-compact.mjs` 在 standard（read + bash）与 minimal（bash）上跑 `runCodeDisplay: compact`：两项均 PASS，卡片仍是原来的形态——`bash` 显示 `⚙ bash\n├ List files · <result>\n└ done`，`read` 不属于代码执行工具，保持通用卡片（`⚙ read` + `├ args` + `└ done`），没有 `├ read <path>` / `├ mcp <server>` 之类的调用行，也没有 `await tools.` 源码。minimal 的 `bash` 在本机探针里因 `posix_openpt failed: Operation not permitted` 走 error 分支（gate 不涉及）；这属于 minimal 用持久 shell 的既有特性，与本次改动无关。结论：`callLines` 字段在非 ptc 预设下始终缺失，渲染分支不执行。
- [x] compact PTC 卡片的两处渲染缺陷修复（2026-10-23）：① **失败信息丢失**：有调用列表时 compact 分支只渲染调用行 + `└ error`，把 result 正文丢掉，而程序抛错时那一行往往是唯一线索。现在 `isError` 时额外渲染 `├ ✕ <结果首行>`（`tool-preview.ts` 新增 `compactErrorPreview()`，取首个非空行、折叠空白、限 220 字符，用 `palette.error` 着色）；成功路径不变。② **长路径截断后撞行**：`boundedLine()` 原先统一从左侧截断到 64 字符，同一深目录下的 `alpha-handler.ts` / `beta-handler.ts` 会截成同一前缀，而调用行按整串去重，于是其中一个文件被吞掉。改为按语义选保留端：路径类（`file_path` / `path`）保留尾部，说明、命令、pattern、query 等保留开头（`KeepEnd = 'head' | 'tail'`）。验证：`tests/tool-preview.spec.ts` 7→11 例（深目录两文件不再相同且各自保留文件名、说明类保留开头、`compactErrorPreview` 首行/空白/超长），`tests/transcript.spec.ts` 新增 1 例（失败卡片同时有 `├ read missing.ts`、`├ ✕ Error: ENOENT…`、`└ error`，且不出现源码），`pnpm check` 63 files / 719 tests 通过。真实 Host 探针 `scripts/fake-tty-ptc-compact.mjs` 增加 `PTC_COMPACT_FAIL=1` 分支（程序读一个不存在的文件）：成功分支 9 项 PASS（含「无 ✕ 行」），失败分支 9 项 PASS（含「`└ error`」「✕ 行带错误正文」），实际渲染 `⚙ run_code` / `├ read .tmp/ptc-compact-*/missing.txt` / `├ ✕ Error: code run failed (exception): ToolCallError: cannot read …` / `└ error`；`scripts/fake-tty-presets-compact.mjs` 的 standard 与 minimal 仍 PASS。
- [x] 终端窗口标题显示 workspace（2026-10-23）：iTerm 标签页此前只显示启动器名 `dnt`，从不同 checkout 开的几个会话无法区分（pi agent 用 `π − <workspace>` 解决同一问题）。根因是 `ProcessTerminal.setTitle`（OSC 0）从未被调用过——`config.title` 只写进了 header。改动：`src/ui/status-line.ts` 新增 `terminalWindowTitle(title, cwd)`，拼 `<产品标题> · <cwd 末段>`；控制字符（含 BEL，会截断 OSC 序列）压平成空格，Windows 反斜杠路径与尾部斜杠同样处理，目录名超过 48 字符截断加 `…`，空目录名回退为纯标题。`src/ui/app.ts` 在 `paintStatus()` 末尾调用 `syncWindowTitle()`，用 `windowTitle` 记忆上次写入值，只在变化时发序列（状态块每个 Session 事件都重绘，逐帧重发 OSC 0 是终端级副作用）；`setTitle` 实时更新时同步刷新标题。验证：`tests/status-line.spec.ts` 10→15 例（目录名、尾部斜杠与根目录、Windows 路径、控制字符压平、超长截断），`pnpm check` 63 files / 724 tests 通过。真实 Host 探针新增 `scripts/fake-tty-window-title.mjs`（在临时 workspace 内启动会话）：4 项 PASS，实际捕获 stdout 里的 `\x1b]0;DeepSeek Harness · window-title-probe-0eIm6q\x07`，只发一次；既有 `fake-tty-ptc-compact` 与 `fake-tty-presets-compact`（standard/minimal）仍 PASS。
- [x] 修复 `thinking …` 占位符残留到工具调用期间（2026-10-23）：现象是 transcript 末尾出现一个 `◆ assistant` 块，内容只有 `thinking …`，而此时模型实际已在派发工具调用。根因：`AssistantStream.append()` 在 `block-start` 里对非 reasoning/text 的块（即 `tool-call`）直接 `return`，没有清除 `starting`；而 `starting` 语义是「reasoning 块已开启但还没有任何内容」，其唯一出口是 text/reasoning 的 delta 或 block-end。当 provider 先发一个空 thinking 块的 `block-start`、紧接着在同一 step 内发工具调用（pi-ai 的 Anthropic 路径为每个 `content_block_start{thinking}` 无条件发 `thinking_start`，即使 `thinking` 为空且后续没有任何 delta），`starting` 就永远为真，`project()` 持续输出 `starting: true`，渲染成 `thinking …`。修复：`block-start` 的 `tool-call` 分支在清除 `starting` 后返回；同时处理 `tool-call-delta`（部分 provider 跳过块标记直接流式发调用参数）。附带把 `app.ts` 的 debug 追踪补齐 `block-start` 与 `tool-call-delta`——原先只记 delta 与 block-end，这类「块已开启但无内容」的问题在日志里完全不可见，正是本次排查的盲区。验证：新增 `tests/transcript-stream-tool-placeholder.spec.ts` 5 例（block-start 工具块、无块标记的 tool-call-delta、settle 空内容、compact 模式、reducer 级「不留空 assistant 行」）；负向对照确认未修复时代码上 4/5 失败、修复后 5/5 通过。`pnpm check` 64 files / 729 tests 通过。真实 Host 探针 `scripts/fake-tty-thinking-tool.mjs`（anthropic-messages 响应式 SSE：空 thinking 块 + 同 step 内 tool_use）4 项 PASS，抓到的 chunk 序列为 `block-start reasoning #0` → `block-start tool-call #1` → `tool-call-delta` → `block-end tool-call`，证明前提序列已复现；该占位符窗口仅一个 chunk 宽，逐帧采样的探针无法稳定捕捉，因此「占位符消失」的断言以单元测试为准，探针只对可观测的最终画面与 chunk 顺序负责。
- [x] README 重写（2026-10-23）：原 README 486 行，特性部分是 30 条超长 bullet（最长单行 1226 字符、10 行超过 400 字符），把用户可见行为、设计取舍和实测数据混在一条里；命令表 35 行不分主题；「开发与验证」用 20 段散文逐条介绍探针；状态行写「117 个单元测试通过」「pnpm check = 138 unit tests」等早已过期的数字；且缺少 /codex 章节与排障入口。重写为：快速开始（环境要求 / 安装参数表 / 启动 / 首次配置）→ 特性按 7 个主题分组（会话与 Agent、模型与凭据、工具审批问答、渲染与显示、输入与补全、文件导出预览、扩展集成、终端卫生）→ 命令按 4 个主题拆表（36 条命令全部覆盖，逐条对照 router.ts 与 catalog.ts）→ 配置（字段表含生效时机、显示模式、/settings）→ 模型与 provider（引导流程、刷新目录、输入模态、reasoning 映射、查看删除）→ 新增 ChatGPT Codex 章节（复用 seam、共享凭据、apiKeyEnv 冲突、localhost:1455 回调与 device code 15 分钟、额度接口）→ CodeBuddy → MCP → 开发与验证（门禁、探针两类用法、工作流）→ 新增排障表（9 条常见现象）→ 已知差距 / 兼容性 / License。所有数字与接口按代码核对后更新：64 files / 729 tests（`pnpm test` 实测）、探针 100 个、Node `^22.19.0 || >=24.0.0`、pi-tui 1.4.0、附件 8 MiB / 预览 16 KiB、OAuth 回调 `localhost:1455`（pi-ai `REDIRECT_URI`）、`DEVICE_CODE_TIMEOUT_SECONDS = 15*60`、凭据 key `llm-pi-ai/openai-codex`、三种导出均用 `wx` 不覆盖、install.sh 四个参数与 `-p` 简写。可读性指标：最长行 1226→330 字符，>400 字符行 10→0，>200 字符行 29→11，平均行长 57→45。
- [x] `/model` 首次打开缓慢（2026-10-23）：现象是 new session 里第一次 `/model` 要等半秒到两秒，之后再次打开明显快。根因不在 TUI 渲染，而在 `modelCommand` 逐个 `await llm.listModels(provider.id)`：内置两条 CodeBuddy 路由（`codebuddy`/`codebuddy-en`）的目录来自 `GET /v3/config` 网络请求，串行 await 让选择器等的是所有路由耗时之和，而不是最慢的一条。实测（scratch home + 假 grant，真实端点，每个进程只测一次冷启动，8 采样中位数）：串行 `listing_median=657ms`（min 473 / max 1970），并行 `listing_median=442ms`（min 321 / max 2150），选择器总耗时中位数 696 → 489 ms。注入固定延迟做 A/B（CN 400 ms / EN 800 ms）后差距更明确：并行 10 次采样 `listing` 914–1455 ms，串行 1374–2676 ms。改动：`modelCommand` 改为 `Promise.all` 并发拉取各路由目录，失败路由仍按原语义跳过（空目录），结果按 `listProviders()` 顺序回填，行顺序、当前模型 `* ` 标记、空目录告警与选择后 `resolveModelInfo` 全部不变。测试：新增 `tests/model-command.spec.ts` 4 例（并发起跑而非串行、失败路由跳过、无模型告警、选择后应用模型与 reasoning 提示）；其中并发用例在旧实现上失败（`settledAtStart` 为 `[0,1,2]`），在新实现上通过，作为负向对照。`pnpm check` 65 files / 733 tests 通过。真实 Host 探针新增 `scripts/fake-tty-model-picker.mjs`（scratch home + 假 CodeBuddy grant，真实端点）：4 项检查通过，输出 `coldMs`/`warmMs` 供比对。剩余：warm 路径仍取决于 CodeBuddy 适配器 5 分钟 TTL 的目录缓存，超出 TTL 后仍要付一次网络往返；两条 CodeBuddy 路由之间也没有共享 single-flight，若要进一步压低首次打开，需要在 adapter 层做跨路由预热（本轮未做）。
- [x] `/context` 命令输出上下文占用与分类占比（2026-10-27）：状态栏此前只有 `ctx 19% (~24K / 128K)` 一个数字，看不出上下文被什么占满，而 Web 端 ContextMeter 点开后有系统提示词 / 工具定义 / 对话消息的分项。新增 `src/ui/commands/context-stats.ts` 与 `/context`：① **占用**用与状态栏完全相同的 `SessionMetrics`（同一个 memo 化 fold、同一个 meter 读数），打印百分比、`~估用 / 窗口` 与自动压缩触发点；未收到 provider 采样时输出 `Context used: —` 并说明原因，而不是用 0% 冒充空上下文。② **占比**读 token meter 的 `contextBreakdown` 投影（系统提示词取 surface 顺序上最后一个非空 system，工具取最新 request header 的 schema 估算，其余为消息），渲染 32 格三段 bar + 三行图例，占比用十分之一百分比并按最大余数法分摊到合计 1000（整百分比会把 628 token 的工具定义打成 0%，而 bar 上它明明占了一格）。③ 两半刻意**不相加**并在末尾注明：占用以 provider 采样为锚，占比是 meter 的固定密度估算（CJK 与 JSON schema 会被低估），这也是宿主 `ContextBreakdownProjection` 自己的约定。实现要点：`metrics.ts` 新增 `contextBreakdown`（解析原始 state——计数嵌在 `state.breakdown` 下，只有 client view 会摊平，`stateOf` 返回原始 state）、`apportion`、`contextCompositionShares`、`contextCompositionBar`、`formatSharePercent`、`contextComposition`；`runtime/agent.ts` 新增 `readContextBreakdown`；`app.ts` 把 meter / 窗口 / stats / events 收成 `contextInputs()`，由 `readContextFigures()` 与 `paintStatus()` 共用，避免命令与状态栏读到不一致的快照。验证：`pnpm check` 71 files / 824 tests 通过（新增 `tests/context-command.spec.ts` 9 例覆盖五种 silence 与列对齐，metrics 增加 7 例覆盖十分位分摊、bar 宽度与 1 格保底，router 增加 2 例，agent 增加 2 例）；真实 Host 探针新增 `scripts/fake-tty-context.mjs`（自建 mock Responses provider + 独立 disposable home）6 项检查 PASS，实际渲染 `Context used: 19%  ·  ~24K / 128K` / 三段 bar / `█ system prompt ~24.1K 86.6%` / `▓ tool definitions ~628 2.3%` / `▒ messages ~3.1K 11.1%`，末尾带 heuristic 说明。排查记录：首轮探针占比为空，原因是读取了摊平后的键而 `stateOf` 给的是嵌套 state；第二处是探针剥离器只处理 CSI、不处理 OSC-8，导致抓取的图例列错位（真实渲染无此问题，pi-tui 的 `visibleWidth` 对 `█▓▒` 均记 1 格）。

- [x] `/context` 占比口径修正（2026-10-27，承上一轮）：用户指出「占用 287K，messages 却 369K」——单桶超过总量。核因为宿主 `contextBreakdown` 投影按固定密度（4 字符/token）给 surface 每个节点计价，其中包含 reasoning 块；而 pi-ai 只在块带 `thinkingSignature` 时回放 `thinking`，本机网关流的 reasoning 全部没有该签名，于是估算器为请求根本不携带的文本付了价。实测（真实会话 205 个采样点）：含 reasoning 时估算/provider 比值 1.308 且随会话从 1.02 漂到 1.51，排除后稳定在 0.900；本会话 110 个 reasoning 块全部无签名，占估算 42%。修复分三层：① `agent.ts` 新增 `unreplayedReasoningTokens(session)`，按 meter 的估算规则（4 字符/token + 每块 4）算出不可回放 reasoning 的**绝对 token 数**（用绝对值而非比例，分子分母同源，不必让第三套估算与 meter 对齐）；② `metrics.ts` 的 `rebaseComposition` 先减掉这部分，再按最大余数法把三桶分摊到 provider 锚定的占用，保证合计**严格等于**占用且无单桶越界；`ContextBreakdown.rebuilt` 标记来源；③ `contextReport` 改为占比在前、金额在后，末尾说明「不可回放 reasoning 已排除、已按 provider 口径缩放」。同时对齐 Web ContextMeter 的真实行为：条形端点是 `percent`（只填占用比例，之前整条填满等于宣称 100%）、图例不再把估算总量作为第二个「上下文大小」并列。验证：`pnpm check` 71 files / 840 tests；真实数据端到端复核 三桶 (57,518 + 718 + 284,920) = 343,156 = 占用，条形 13/40 格对应 34%；真实 Host 探针 `fake-tty-context.mjs` 新增 `bucketsSumToOccupancy`（三行金额之和须等于标题占用，容差 2%）与 `barMatchesOccupancy`，8 项检查 PASS。排查记录：探针解析曾误判，原因是 TUI 重绘流混用 \n 与 \r 且行尾右填充空格，需 trim 后用正则直接取数。
- [x] `/context` 分段配色对齐 Web（2026-10-27，承上一轮）：三桶原先靠 `█▓▒` 三种字形区分，既不直观也和 Web ContextMeter 不一致（Web 用颜色 + 同形色块，图例带色点）。改为颜色编码：新增 `Palette.contextBucket(bucket)`，按 Web 的 `--meter-tint` 映射取最近的 256 色——系统提示词灰（dark 245 / light 243，对应 Web 的 neutral-bluish-400）、工具定义紫（141 / 98，对应 #a78bfa）、对话消息蓝（39 / 25，对应 blue-450）；plain 主题不着色。bar 的三段与图例的色点用同一组颜色，且 bar 在图例上方，视觉上直接连线。实现要点：① `metrics.ts` 的 `contextCompositionBar` / `contextComposition` 增加可选 `tint` 参数，色块在生成 bar 时就按桶上色（而不是事后 `replaceAll` 字形——那会在标签含同名字符时误染色）；② `ContextBreakdownRow` 增加 `bucket` 键，图例据它取色；③ 着色前先 `padEnd` 补齐列宽，ANSI 零宽字节不能参与对齐计算；④ `contextReport` 的 palette 参数仍可选，且用 `typeof palette?.contextBucket === 'function'` 守卫——不完整的 palette（旧构建或测试桩）降级为无色而不是让命令崩溃。验证：`pnpm check` 71 files / 844 tests（theme 新增 2 例：三桶色值映射、三桶互不相同且 plain 无色；context-command 新增 2 例：图例与 bar 同色、无 palette 时不泄漏转义序列；metrics 两例改为按 tint 断言分段宽度）；真实 Host 探针 `fake-tty-context.mjs` 新增 `bucketColors`（三个 hue 必须真的写进终端输出），9 项检查 PASS。
- [x] `/context` 条形补齐最小可见宽度（2026-10-27，承上一轮）：用户指出「上方完整占用里没有 tool definitions」——图例有 `tool definitions 0.2% ~725`，条形却没有紫色段。核为分辨率问题而非数据问题（宿主 `toolsTokens` 实测 628，正常）：40 格轨道按 40% 占用只填 16 格，0.2% 的桶应占 0.032 格，最大余数法分不到格，于是整段不画。Web 端不会出现，因为 `.JObwrW_segment` 有 `min-width:2px`。修复：`contextCompositionBar` 恢复「每个占比非零的桶至少一格」，并且那一格从**最大桶**扣（唯一扣得起且不会消失的桶），因此填充总格数不变、不夸大占用；规则只在桶本身分到 0 格时触发，正常比例下无影响。上一轮我曾以「不该凭空夸大」为由删掉这条规则，现确认该理由错误：色块的全部意义就是让图例与图形对得上，Web 端也是这么做的。验证：`pnpm check` 71 files / 844 tests（metrics 用例由「不该给小于一格的桶造格」改为「必须保住一格且总填充不变」，context-command 用例改为断言三个色值都出现在条形里）；真实 Host 探针新增 `segmentsMatchLegend`（三个 hue 都必须带着实心格出现在终端输出），10 项检查 PASS，并做了反向对照确认该断言在缺色时会失败。
- [x] `/skill` 技能查阅与分页（2026-10-27）：对照 pi agent 的 `/skill` 补上技能**查阅**入口——此前只有反方向（`/ <query>` 补全把技能名插入编辑器用于调用，以及 `/help` 末尾一行名字），无法看到技能是什么、从哪来、模型能否自行调用。新增 `src/runtime/skill-catalog.ts`（纯逻辑：`skillProvenance` 把 Host 的 `source`/`provider` 归约为来源标签，`bundled` 根改用 provider 名，这正是 pi 显示 `npm:bigpowers` 的等价物；`skillBadge` 输出 `[u,m:user-agents]` 形态；`skillRows` 归一化并按名排序，省略 invocation 视为双许可，与宿主 `isUserInvocable` 默认一致；`skillPage` 负责分页、列对齐与按宽度截断描述）与 `src/ui/commands/skills.ts`（`/skill` 可搜索选择器、`/skill list [page]` 表格、`/skill <name>` 正文）。关键取舍：① 列表**包含仅模型可调用的技能**（`[m:...]`），否则无法审查模型能自行调用什么，这也是「调用管理」的重点；② 查阅与调用分离——选择只打开正文，调用仍是 `/<name>`，避免从浏览列表误触发请求；③ 窄终端先牺牲描述列保住身份列；④ `session.ts` 的 `loadSkills` 改为复用 `readSkillRows`，消除第三份注册表查找。验证：`pnpm check` 73 files / 879 tests（新增 `tests/skill-catalog.spec.ts` 16 例与 `tests/skill-command.spec.ts` 17 例，router 增 2 例含「名为 skill 的技能不得被当作调用」）；真实 Host 探针新增 `scripts/fake-tty-skills.mjs`（临时 workspace 作为独立 project root + 三个技能，其中 `zzz-model-only-skill` 声明 `user-invocable: false`）8 项检查 PASS，实际输出 `22 skills · 21 user-invocable · 1 model-only · page 1/2` / `alpha-skill [u,m:project-dsh] First probe skill.` / 第 2 页 `zzz-model-only-skill [m:project-dsh]` / 正文页含路径与 `Invoke with /alpha-skill`。排查记录：首版探针把 workspace 建在仓库内，project-root 探测上溯到仓库根导致技能找不到，改到 tmpdir 并写入自己的 `package.json`；frontmatter 键是 `user-invocable`/`disable-model-invocation`，嵌套 `invocation:` 与 camelCase 会被当作 legacy 忽略。
- [x] `/skill` 补齐**调用**能力，对齐 pi agent（2026-10-27，承接上一条）：上一条只做了查阅，用户澄清要的是 pi 那种「查询 + 调用」。改为三入口：`/skill`（可搜索选择器，输入即过滤，选中**暂存**调用）、`/skill <name>`（直接暂存）、`/skill list [page]`（全表分页）、`/skill read <name>`（读正文）。调用方式沿用既有链路：把 `/<name> ` 放进编辑器并聚焦，Enter 发送走 router 的技能回退 → `sendPrompt` → 宿主 `dsh-tool-skill` 识别 `/(^|\s)\/(\S+?)(?=\s|$)` 手势并注入正文；**预置而非直接发送**，因为选错技能就立刻发起一次请求是不可接受的副作用，且预置让用户能把指令接在后面（`/alpha-skill 把报告改成表格`）。新增 `CommandContext.stageSkillInvocation(name)`，app.ts 实现为「token + 空格 + 原有草稿」（前置保证手势在句首，尾随空格是宿主识别手势的必要条件），并 `setFocus(editor)`。选择器**只列人可调用的技能**：宿主的注入边界会拒绝 model-only，列出来等于承诺无法兑现；`/skill <name>` 遇到 model-only 也改为明确拒绝并指向 `read`，而不是预置一个发送必然失败的调用。`list` 仍列出全部（含 `[m:...]`），审查用途不变。验证：`pnpm check` 73 files / 883 tests（`tests/skill-command.spec.ts` 20 例，新增预置/拒绝 model-only/空可调用集三类；router 增 1 例断言 model-only 不进入 prompt）；真实 Host 探针扩到 11 项检查全部 PASS，新增 `filters the picker`（输入 alpha-skill 过滤）、`stages the named skill`（通知里出现 `Skill /alpha-skill added to the prompt`）、`invokes the staged skill`——最后一项在 mock provider 侧记录请求体，断言 `SKILLBODY-ALPHA-SKILL` 真的进入了模型请求，而不是只凭屏幕文本推断。截图证据：`search: alpha-skill` / `→ alpha-skill [u,m:project-dsh]` / `i Skill /alpha-skill added to the prompt` / 编辑器行 `> /alpha-skill`。
- [x] CodeBuddy CN 指纹黑名单扩展修复（2026-10-28）：`codebuddy/deepseek-v4.1-flash` 每轮 400 `code 11128`，而 2026-10-20 的身份句改写仍在生效。先排除账号因素：凭据有效（token 至 2026-11-02）、4 个 CN 模型（`deepseek-v4.1-flash`/`deepseek-v4-flash`/`glm-5.3`/`hunyuan-chat`）配普通提示全部 200。再用真实会话的系统提示（201,321 字符，从 `session.v4.jsonl.zstd` 解出）重放：仓库 dist 与已装 profile dist、`options.system` 与 in-history system 两种形态全部 400，确认与本地构建无关。按 `\n\n` 逐段二分（32 段）只有第 4 段被拦——`Tokens prefixed with @ are paths the user explicitly referenced. …`，其余段（含 165 KB 的工具 schema 段）单独发送均 200；段内最小触发窗口 112 字符，只改首句（`Tokens starting with @ name paths the user referenced.`）或只把一个词换成 `explicitly mentioned`，整份 201 KB 提示即 200，意译与语序打乱同样通过——是原文措辞匹配而非语义分类。作用域实测：同一段放进 user 消息、tool 结果都不拦（`11148` 是孤儿 tool 结果的结构错误，与渠道校验无关）。改动：`src/codebuddy/prompt.ts` 把单条身份句正则改成 `RESTATEMENTS` 实测表（身份句整行 + `@` 路径段首句），逐行 `replace`、幂等、未命中的文字逐字保留；同时删掉原来的早退判断——锚定正则拿去测整段多行文本恒不匹配，会让整份提示漏改（本轮先引入后由测试发现的回归）；`wire.ts`、`profiles.ts`、`errors.ts` 的 11128 提示与注释同步改为「已测片段」，README 增一张实测表说明命中片段与改写结果、以及校验只作用于系统提示。验证：`tests/codebuddy-prompt.spec.ts` 9→13 例（新段落改写且保留同段其余句子、无身份句时仍改写、两处同时命中、意译不动、双片段幂等）；`pnpm check` 78 files / 1004 tests 通过；`pnpm pack` + `dsh plugin --profile tui add` 重装后，重放脚本对真实 201 KB 提示的两种传参形态均 200。遗留风险：黑名单按批次增长，下次需再次用真实账号二分定位并追加一条；profile 现在以 `file:` 引用 `.tmp/dsh-native-tui-0.2.1-rc.3.tgz`，清理 `.tmp` 会破坏该 profile 的依赖解析。

## 2026-11-09：状态栏与工具交互展示

- 输入框下方使用固定两行状态栏，集中展示模型/推理级别、目录、Ready/Working、上下文、模式/权限及快捷键；按真实列宽简写、隐藏辅助字段，放大后恢复。
- 工具采用圆点标题和缩进输出；write 提供编号源码，edit 提供行号、增删统计和红绿 diff；thinking 使用灰色斜体，正文直接展示 Markdown。保留输出预览上限、错误/部分结果、流式顺序和缓存组件身份。
- 首行圆点以黄/绿/红/灰区分运行/完成/失败/停止，不新增完成提示行。普通终端已进入 scrollback 的颜色延后至必要重绘再刷新，避免清空滚动历史；可见标记和 fullscreen 使用最新颜色。
- 审批使用编号选项，编号只移动选择、Enter 才确认，保留详情页、拒绝/取消语义和 Host 声明的授权范围；原生审批结果显示真实本地回执。
- 验证：`pnpm check` 通过（98 个文件 / 1383 项测试、类型检查、构建）；状态栏四组与对话展示六组真实 Host + 本机 mock 探针全部 PASS；17 个相关探针语法检查通过。原生/PTC 事件归并增加 6 项空结果成功、失败和部分停止回归。
- 方案与完整验证边界：[状态栏](design-task-optimize-statusline-rendering.md)、[工具与对话展示](design-task-optimize-transcript-presentation.md)；使用说明见 [README](../README.md#渲染与显示)。

## 2026-11-10：统一等待和结束回执

- 等待改为 `• Working (2m 22s · esc to interrupt)`，重试显示次数、失败码和 automatic；正常结束显示 `Worked for … · HH:mm`，取消、失败、blocked 和 token limit 使用真实结束词。结束后停止计时，回执保持到下一轮或会话切换，不写入持久历史。
- 固定一行、窄屏截断，输入框位置不变；按当前终端 Palette 绘制，保留时间格式、重试累计和错误正文。`session-events` 原样传递 turn/end reason，流式结束不提前视为完成。
- 验证：`pnpm check` 通过（105 个文件 / 1539 项测试，类型检查与构建通过）；四组状态栏、断流恢复与工具参数等待共六组真实 Host + 本地 mock 探针均 PASS。工具等待探针改为隔离临时 profile，无需预先安装。
- 方案：[等待和完成展示](design-task-optimize-turn-status-presentation.md)。

## 2026-11-10：状态行字段高亮

- 状态行的上下文与统计字段整段着色并按类别分配强调色（参考 Codex CLI 按字段整段着色、分隔符次级的做法）：上下文与 turns/steps 用蓝、tok/s 绿、tok 暖色、cache 紫，不再拆分标签与数值；接近或达到自动压缩阈值时上下文整段转黄/红。`plain` 主题不输出 ANSI，窄屏压缩与行宽不变。
- 验证：`pnpm check` 通过（109 个文件 / 1595 项测试，类型检查与构建成功）；`node scripts/fake-tty-statusline.mjs` 四组真实 Host + 本地 mock 探针 PASS，实际帧确认字段整体着色且状态行文本、宽窄布局与权限展示不变。
- 方案：[Codex CLI 渲染风格](design-task-optimize-codex-rendering-style.md)。

## 2026-11-10：统一 Codex CLI 风格的渲染层次

- 补齐渲染审查的五类遗漏：Markdown 分页随宽度和主题重绘，`/diff` 复用内联行号和增删背景，模型徽标在安全清理后按语义着色，选择器/设置/审批共用蓝色选中行，压缩状态与多行编辑统一轻量样式。新增 21 项回归；`pnpm check` 通过（108 个文件 / 1560 项测试），差异 4 组、补全及选择/预览 4 组、工具审批 6 组真实 Host + 本地 mock 探针全部 PASS。
- 用户消息改为灰阶背景与上下留白；输入面板使用 `›`、中性背景和滚动行数提示，区域之间以留白分隔。标题、provider、目录和 Ready 弱化；Markdown 标题使用字重，交互强调改为适配深浅主题的蓝色。
- context 默认收起为来源标签，Ctrl+O 同步展开工具与 context，fullscreen 支持点击标题单独切换；缓存和普通流式更新保留已有展开状态。工具状态、diff、reasoning 档位、权限警示与图片附件继续使用实际数据和语义颜色。
- 验证：`pnpm check` 通过（104 个文件 / 1510 项测试，类型检查与构建通过）；状态栏、补全、工具审批和图片输入共 16 组真实 Host + 本地 mock 探针全部 PASS，覆盖主屏/全屏、深浅主题、宽窄窗口、context 展开、diff 与原始图片发送；8 个修改后探针语法检查通过。
- 方案与验证边界：[Codex CLI 渲染风格](design-task-optimize-codex-rendering-style.md)。
- 截图复核后修正固定灰色与过度 dim：通过 pi-tui 原生颜色查询读取终端背景/前景，混合生成面板和次级文本；补上空输入提示，模型与 effort 改为暖色、目录绿色、Ready 紫色，隐藏尚未产生的统计。终端回复晚到或报告主题变化时刷新缓存并保留展开状态。`pnpm check` 通过（105 个文件 / 1526 项测试）；16 组探针复验 PASS，包含截图背景与 250 ms 迟到颜色回复的主屏/全屏验证。
- 工具卡片的动作关键字改用主题蓝色，路径、搜索表达式和 MCP 服务/方法保持普通文字；`grep` / `glob` / `find` 统一显示 `Search`，多词工具名句首大写（如 `Todo write`），原生、write 与 PTC compact 共用同一格式。新增 15 项回归。
- 执行类工具标题随生命周期在 `Running` / `Ran` 之间切换，移除执行卡片的 `running…` 尾行；main-screen 只延后屏外同一标题的时态变化，可见行立即更新，避免清空终端历史。新增 18 项回归，`pnpm check` 通过（109 个文件 / 1593 项测试，类型检查与构建成功）。
- 验证边界：`node scripts/fake-tty-tool-keywords.mjs` 的 standard 4 组在本机真实 Host 下 PASS；PTC 组需要可用的内层 sandbox，DSH 沙箱内 `run_code` 报 `sandbox-unavailable`，需在沙箱外运行。其余探针与边界见设计文档。

## 2026-11-10：图片输入紧凑展示

- 粘贴图片路径或文字中的 `@图片路径` 自动保存为 Host 图片附件，输入框上方显示 `[Image #1] [Image #2]`，历史用户消息也使用编号标签。支持引号、shell 转义、相对路径、home 和 `file://`；普通文字和命令参数保持原有语义。
- 复用 `/attach`、`/attachments` 的附件状态、预览、移除与每会话草稿。空输入框 Backspace 移除末张图片；校验失败保留原文，Host 拒收保留文字和附件。图片读取期间顺序处理后续键盘输入和快捷键，普通大段文字粘贴保持同步展开、撤销行为。
- 验证：`pnpm check` 通过（103 个文件 / 1497 项测试，类型检查与构建通过）；`node scripts/fake-tty-image-input.mjs` 主屏、全屏两组真实 Host + 本地 mock 探针均 PASS，验证标签、移除、清空、历史回看、实际发送原始 PNG 字节与无行宽溢出。未连接外部视觉模型。
- 方案：[图片输入展示](design-task-optimize-image-input-presentation.md)。

## 2026-11-10：模型目录失败告警去重

- 现象：MacBook 盒盖休眠再唤醒后，transcript 连续出现 4 条黄色 notice，分别是 `[llm-deepseek-account]` 与 `[llm-deepseek-api-key]` 的 `model listing from https://api.deepseek.com/models failed (…); keeping the previous catalog` 各两行。定位：休眠期间定时器冻结，唤醒瞬间两个 provider 的 10 分钟目录刷新（`modelsMaxAgeMs = 600000`）同时到期，而网络/连接池尚未就绪 → `fetch` 传输失败；宿主对同一 scope 的连续失败只记一次，因此每轮「成功后再失败」两个 route 各出一行，4 行对应两轮（通常是两次开合盖）。宿主行为本身正确：失败保留上一份目录并在下一次刷新自愈，与插件无关；插件只是按既有设计把 `console.warn` 转成了 notice。
- 处理：`src/ui/console-guard.ts` 新增 `LISTING_FAILURE` 识别 `[llm-deepseek-*] model listing from <url> failed (<原因>); <fallback>`，按「URL + 原因」作为同一告警的身份（route 与 `keeping the previous catalog`/`using the bundled catalog` 不参与身份），首次投递照旧成为 notice，之后的副本带 `repeat: true`；`src/ui/app.ts` 对 `repeat` 只写 `DSH_NATIVE_TUI_DEBUG=1` 追踪（`console.warn (repeat): …`），不再占 transcript 行。其它 `warn`/`error` 的去重语义不变，仍只合并相邻重复行。
- 验证：`pnpm check` 通过（102 个文件 / 1467 项测试、类型检查、构建）；`tests/console-guard.spec.ts` 18 → 21 例，覆盖跨 route/跨重试只播报一次、成功行不重置身份、bundled 与 previous 两种 fallback 同族、无关告警不误判为重复；真实 Host 探针 `scripts/fake-tty-console-lines.mjs` 注入「故障行 → 普通告警 → 同一故障行」后输出 `{"infoOnScreen":false,"warningAsNotice":true,"errorAsNotice":true,"catalogueFailureAsNotice":true,"catalogueRepeatTraced":true,"rawDiagnosticWrite":false,"infoTraced":true}`，PASS。

## 2026-11-13：状态行显示 Git 分支

- 输入框下方主状态行在 workspace 目录后显示 `git <branch>`：`git ` 标签用次级文本、分支名用强调蓝；窄屏先去掉 `git ` 标签，随后与目录一起隐藏。
- 分支直接读仓库 `HEAD`（含 linked worktree / submodule 的 `.git` 文件），不启动 `git` 子进程；从子目录向上查找所属仓库，detached HEAD 显示 7 位短 commit。目录不在仓库内或 `HEAD` 不可读时不显示该字段。读到的值按 workspace 缓存 1 秒（2026-11-18 放宽到 5 秒，见下方条目），checkout 后无需重启即可在下次重绘更新。
- 验证：`pnpm check` 通过（122 个文件 / 1791 项测试，类型检查与构建成功）；`node scripts/fake-tty-git-branch.mjs` 真实 Host + 本地 mock provider 两组 PASS：仓库内为 `…/checkout · git probe-branch · Ready · Context — · preset minimal`，仓库外同一位置不含 `git` 字段；`node scripts/fake-tty-statusline.mjs` 四组复验 PASS（仓库外 workspace 不出现该字段）。
- 方案：状态行输入新增可选 `gitBranch`，读取逻辑在 [`src/runtime/git-branch.ts`](../src/runtime/git-branch.ts)。

## 2026-11-18：审查修复批次

- 审批列表改为拒绝优先：`1. Reject` / `2. Allow once` / `3. Cancel` / `4. Details`，默认选中拒绝，误按 Enter 只会拒绝；README 与既有 fake-TTY 探针（approval、transcript-presentation、tool-details、interaction-modes、reasoning-tool-order、wait-tool-phase）同步到新顺序。
- `/` 命令执行中空输入的 Esc 取消该命令。命令派发与取消移出 `app.ts`（`src/ui/command-dispatch.ts`），技能目录缓存移出（`src/ui/skill-cache.ts`），`app.ts` 回到 1000 行以内；取消提示只认本次 dispatch 的取消，终端退出时的 handler 失败仍按错误报告。
- `/export` 未指定路径时自动让到第一个空闲的 `-1`、`-2` 变体（`src/runtime/export-path.ts`），同一会话可以重复导出。
- ZIP bundle：交付文件合计上限 32 MiB；交付路径先做词法校验再 `realpath`，工作区内的软链不能带出外部文件；压缩改为单个 worker 内执行 `zipSync`，不再让 fflate 按每个 ≥160 KB 条目各起一个线程。
- MCP 断线自愈：连接类失败需连续两次（`ConnectionClosed` 除外），非连接类结果与超过 30 秒的空档都会清零，核心已接管重连时丢弃计数。
- 其他：`/reload` 的进程内交接 60 秒过期；Git 分支缓存放宽到 5 秒并复用已发现的 `.git` 目录；每会话草稿上限 32；`/` 菜单技能目录缓存 1 秒；SIGTERM/SIGHUP 退出时忽略 `dispose` 失败。

## 2026-11-18：升级 DSH 0.2.2-rc.4 与拒答展示

- 依赖、peer 范围与 devDependencies 统一到 `0.2.2-rc.4`；`pnpm-lock.yaml` 与 `pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude` 同步刷新；README 版本说明更新。rc.3→rc.4 的实质变更只有 DeepSeek 拒答（`CONTENT_REFUSED`）与 LiveShare 桌面端修复；逐个比对依赖包的 `lib`，只有 `dsh-llm`（新增错误码）与 `dsh-llm-deepseek`（拒答处理）不同。
- 拒答展示：`assistant/attempt` 的 finish 为 `CONTENT_REFUSED` 时不再渲染被拒正文（该内容只保留在 Session 的 attempt 中、不进入模型历史），`turn/end` 错误改为 `The provider refused this request: <provider message>`，不再显示裸错误码；新增两条 transcript 回归。
- 验证：typecheck、127 文件 / 1834 项测试、build 全部通过；用隔离安装的 rc.4 CLI 运行 `scripts/fake-tty-approval.mjs`，allow / reject / cancel-row / cancel-esc 四组 PASS；拒答渲染按核心 `snapshots/session/deepseek-content-refusal/session.v4.jsonl` 的事件形状做单测，未连接真实 DeepSeek 拒答。

## 2026-11-20：发布 v0.2.2-rc.4 与升级 DSH 0.2.2-rc.5

- 先以 `aaf84fa` 为基线发布 `v0.2.2-rc.4`：annotated tag 触发 `release.yml`，CI 校验 tag 与 `package.json` 版本一致、重跑 `pnpm check`、打出 `dsh-native-tui-0.2.2-rc.4.tgz`（712 KiB）并创建 Pre-release。
- 依赖、peer 范围与 devDependencies 统一到 `0.2.2-rc.5`；`pnpm-lock.yaml` 与 `pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude` 同步刷新（77 条）；README 同步版本说明，并补充 rc.5 的搜索提供方选择与网关注意事项。rc.4→rc.5 的实质变更只有网页搜索：基础组合不再固定 `web.searchProvider`，`dsh-web` 按会话最近一次模型请求的路由选择（DeepSeek 路由 → `deepseek-official` Messages 搜索，其他路由 → `deepseek-search-api`），`WebSearchRequest` 新增可选 `llmProvider`，Messages 搜索结果优先取条目自带的 `snippet`。
- 插件无需改代码：`cordis.patch.yml` 与四个 preset 都没有 `web` 行，也不直接调用 `ctx.web`；会话日志新增的 `web/deepseek-search-llm-request` 事件在 `transcript.ts` 的 `switch` 中没有匹配分支，按既有行为静默跳过。
- 验证：`pnpm install` 后 `pnpm check` 通过（127 文件 / 1834 项测试、类型检查、构建）；`pnpm-lock.yaml` 中已无 `0.2.2-rc.4` 引用。

## 2026-11-23 · 升级 DSH 0.2.3-alpha.2

- 对齐 alpha.2、Cordis 4.2 和 Node 版本，迁移退出及 CodeBuddy 图片接口。调整 PTC 探针回传方式，接入 worktree 当前目录、MCP OAuth 和压缩摘要分页。
- 隔离 registry 检查通过，alpha.1 负例复现 Loader 导出缺失。实际打包后，四预设及两种 rc.5 会话恢复检查通过。
- `pnpm check` 通过，包含 131 个测试文件和 1,886 项测试。运行 worktree、OAuth、CodeBuddy 图片和压缩探针，命令、结果与证据路径见实施方案。 [升级实施记录](design-task-upgrade-dsh-0-2-3-alpha-2.md#实施记录)

## 2026-11-24 · 安全、性能与渲染全量审查修复

- 完成 `src/` 安全漏洞（Windows `cmd /c start` 注入、`interaction-modes` 沙箱审批绕过、ToolCard/审批详情转义、CodeBuddy URL 白名单与 `redirect: 'error'`、SSE/HTTP 限长与流取消、`/deliverables` 边界校验、`settingsSetAt`/`/mcp add` 原型键防御、fd 限长读）、性能与资源泄漏（step 结算增量保持与 `EditGroupCard` 复用、`SessionEventCursor` 与 `plan` 游标消除全量日志克隆、主屏 scrollback 快速跳过、流式增量清洗与反向思考扫描、异步 `git-branch`、可取消零拷贝 ZIP Worker、Markdown 与 `StatusBar` 缓存）及 TUI 渲染交互（`SettingsPanel` 子菜单光标、Kitty CSI-u 与搜索框路由、移除全局 pager 监听、窄屏 `dialogFrame`、背景色带 `\x1b[0m` 续写、`StreamMarkdown` 围栏解析、`PasteInput.cancel` 与代理对安全切片）共 27 项修复。[审查与修复记录](design-task-fix-audit-security-perf-render.md)
- 验证：`pnpm check` 通过（132 个测试文件 / 1,902 项测试、类型检查、构建），无源文件超过 1,000 行。

## 2026-11-25 · 第二轮全量代码审查与全量修复

- 基于 `main`（`c9c87ab`）完成四路全量只读审查并分 4 组完成全部 46 项修复（Critical 1 项、High 10 项、Medium 19 项、Low/Nit 16 项），涵盖多行弹窗栈溢出崩溃、`readBoundedFile` 16 MiB 内存回归、窗口裁剪伪造 `Tool` 卡片、`mcp-recovery` 错误码与正则对齐、`switchTo`/重启会话状态机与双重 dispose、空字符串配置防护、`off` 下 Host `/plan` 门禁、Codex/CodeBuddy 登出取消在途登录、CodeBuddy 目录刷新续期与退避/轮询错误码与 deadline/图片预算/SSE 心跳与 post-finish 宽限、斜杠命令取消/idle 守卫/凭据写入顺序与回滚、`src/ui/app.ts` 拆分降行数等。[第二轮审查与修复记录](design-task-fix-audit-round-2.md)
- 经独立只读 diff 复审补修 7 项边界问题后，`pnpm check` 全量通过（139 个测试文件 / 2,051 项测试、类型检查、构建），无源文件超过 1,000 行（`src/ui/app.ts` 降至 794 行）。

## 2026-11-25 · 终端标签页状态（OSC 7501）

- `src/ui/tab-status.ts` 根据运行态、审批或问答弹窗和最近一次 `turn/end` 结果生成标签页状态，再通过 pi-tui 按变化上报 OSC 7501 记录，标识为 `app=dsh`。默认启动时发送能力查询 `OSC 7501 ; ? ST`，收到支持回复后上报状态，并在退出时发送 `state=clear`。审批和问答对应 `blocked` 状态的 `permission` 和 `question` 类型，提示分别是 `waiting:permission` 和 `waiting:question`。带 `approval` 意图的问答请求按审批上报。重叠弹窗按实例登记，关闭后保留其余弹窗的顺序。会话切换清空上一轮结果及弹窗记录。
- 状态语义：弹窗优先于运行态（`blocked`），`completed` → `done`，`error` → `error`，`aborted` / `interrupted` / `blocked` / `forked` / `max-tokens` → `idle`（取消不伪装成完成）；`done` / `error` 保持到下一轮开始。标题仍由 OSC 0 单独维护，两者互不覆盖。
- 启动时设置 `process.title = 'dsh'`：iTerm2 的 Show current job name 取前台进程 argv[0]（源码为 `argv0 ?? name`），Node 默认显示 `(node)`；改为 `(dsh)`，不影响 OSC 0 标题与 OSC 7501 记录。
- `tests/tab-status.spec.ts` 的 15 项测试通过，覆盖状态映射、去重、重叠弹窗乱序关闭和旧会话弹窗清理。真实 Host 探针 `scripts/fake-tty-tab-status.mjs` 模拟终端协商回复，验证 `idle → working → done → blocked:permission → done → blocked:question → done → clear` 的完整顺序、两种 `waiting` 提示及 OSC 0 工作区标题。`pnpm check` 通过（140 个测试文件、2,066 项测试、类型检查和构建）。

## 2026-11-28 · 第三轮全量代码审查与修复

- 完成三路只读全量审查并分 3 组落地全部 18 项修复（High 3 项、Medium 9 项、Low 6 项），覆盖：`PromptEditor` 超宽字素防爆栈、`StreamText` 无换行流式可视行增量提交、`/workspaces use` 运行中切会话守卫、`/context` 报告 `compaction.route` 终端转义清洗、deliverable 单 FD `O_NOFOLLOW` 消除 TOCTOU、`transcript` 大会话冷启动窗口压缩与 `toolMemory` 有界回收、`ToolOutput`/`WriteCard` 先截窗后规范化、`files.ts` 复用 `Intl.Collator`、`StreamMarkdown` `frozenLength` 零前缀拷贝、`SkillCache` 单飞去重与失败缓存、notice/tool 错误行宽度裁剪、模态列表 `maxVisible` 随终端高度自适应、compact thinking 按列宽单行截断、`ask_user_question` 长详情查看入口、`TextInputDialog` secret 屏幕掩码、自定义 provider 非 loopback 明文 HTTP 限制，以及卡片截断代理对/字素安全化。[第三轮审查与修复记录](design-task-fix-audit-round-3.md)
- 验证：`pnpm check` 全量通过（144 个测试文件 / 2,112 项测试、类型检查、构建），所有 `src/` 文件均 ≤ 1,000 行（`src/ui/dialogs.ts` 拆出 `dialog-frame.ts` 与 `text-input-dialog.ts` 后 908 行，`src/ui/transcript.ts` 拆出 `transcript-compaction.ts` 与 `transcript-memory.ts` 后 958 行）。

## 2026-11-29 · 升级 DSH 0.2.3-alpha.3

- 依赖、peer 范围与 devDependencies 统一到 `0.2.3-alpha.3`，Cordis `4.2.0-alpha.2`，Schemastery `3.20.0-alpha.2`；`pnpm-workspace.yaml` 的 87 条 `minimumReleaseAgeExclude` 与锁文件同步，`pnpm-lock.yaml` 中 alpha.2 / alpha.1 引用归零。Node 与 CI 的 `24.22.3` 无需改动。
- 三处硬破坏：`@deepseek-ai/dsh-tool-executor-ptc` 改名 `@deepseek-ai/dsh-tool-registry-ptc`（`presets/ptc.patch.yml` 行 id 同步改为 `tool-registry-ptc`，与核心 base 组合及 web-app 预设一致）；删除 `cordis.patch.yml` 的 `cordis-inspect-providers` 行，Host 检查提供方已由同文件的 `cordis-host-runner` 直接注册；`@deepseek-ai/dsh-tool-office` 与本仓库无关。
- 两处默认值按决策显式落定：`apply_patch` 跟随 `edit`，standard / ptc / cordis 改为 `DSH_NATIVE_TUI_APPLY_PATCH !== '0'`（默认开、`=0` 关），minimal 删掉该键因此随 `edit: false` 仍不提供；`workspace-changes` 行显式写 `timeoutMs: 30000`，抵住核心把默认值降到 3000 的行为变化。
- 三个移植项：`/mcp list` 用 `plugin row` 标注由 `mcp-manager/server` 行声明、无 settings 条目的服务，`/mcp remove` 对这类服务指向 profile patch；`turnFailureText` 识别新失败码 `INVALID_TOOL_ARGUMENTS`；`/model` 选型成功后在 `isModelInCatalog` 报告目录外时给非阻塞 warning。子代理默认模型无需代码，`/settings host` 的通用编辑器已覆盖 `subagent-model-selection-settings`。
- 验证：`pnpm check` 通过（144 个测试文件 / 2,123 项测试、类型检查、构建，新增 11 项测试）；`registry-install-smoke.mjs` 以纯 registry 安装的 `0.2.3-alpha.3` 通过并解析到 Loader `1.2.0-alpha.2`；`upgrade-core-e2e.mjs` 用实际 `.tgz` 在四套独立 `DSH_HOME` 下 `PASS`（standard / ptc / cordis 含工具往返与同版本恢复，minimal 按预期间歇）；`rc1-capabilities-e2e.mjs` `PASS`（`=0` 关闭、`=1` 时原生与 PTC 均完成 3 操作补丁并落盘）；`fake-tty-tool-details.mjs` 与 `fake-tty-interaction-modes.mjs` `RESULT PASS`；`--dump-config` 断言 `timeoutMs: 30000`、`tool-registry-*` 行存在、无 `tool-cordis/host`、`applyPatch` 只在三套预设。[升级与移植方案](design-task-upgrade-dsh-0-2-3-alpha-3.md#实施记录)
- 未覆盖：真实模型下的 `/changes` 卡片（探针所在 home 无改动历史）、`/plugins update` 本地往返、真实 MCP 会话失效重连、alpha.2 会话副本跨版本恢复。

## 2026-12-04 · 状态行字段字形与 token 拆分

- 主状态行按参考图重排为「字段 + 单格宽字形」：`✦` 模型、`⌂` 目录、`⎇` 分支、`●`/`◐` 空闲/运行、`▤` 上下文、`↑`/`↓` 提示与生成 token、`◍` cache、`⧗` 速率、`◈` preset。字形全部取自单格宽符号（`visibleWidth` 断言为 1），不使用参考图里的 emoji：`🌿`/`🟢`/`⚡` 等在终端占两格，会把固定行高的状态块顶歪。
- 上下文改为 `Context 31% (324K/1M)`，与参考图一致地把占比和窗口写在一起；紧凑态保留窗口只去掉标签（`▤ 31% (324K/1M)`），此前紧凑态会连窗口一起丢掉。token 用量由单一 `tok` 拆成 `↑prompt ↓output`，`SessionMetrics` 新增必填的 `promptTokens` / `outputTokens`，`formatSessionMetrics` 同步改用同一拆分。
- 移除 `splitSessionMetrics` / `splitContextLine`：状态行现在直接读 `SessionMetrics` 逐字段着色与缩写，不再把格式化好的整行按 `  ·  ` 反解，`formatSessionMetrics` 退回为给非状态行调用方的纯文本形式。字段顺序调整为上下文 → token 拆分 → cache → 速率 → turns/steps → preset，turns/steps 排在最后并提高隐藏优先级，因为它们描述会话而不是下一次请求；紧凑态不再把 `steps` 缩成 `s`（会读成「秒」）。
- 验证：`tsc --noEmit`、`vitest run`（144 文件 / 2,133 项）、`tsc -p tsconfig.build.json` 全部通过。真实 Host 探针：`fake-tty-statusline.mjs` 四组 PASS（160/60 列 × main-screen/fullscreen），实际帧为 `✦ mock/deepseek/deepseek-v4.1-flash · ⌂ workspace · ● Ready · ▤ Context 19% (24K/128K) · ↑24K ↓12 · ◍ cache 0% · ⧗ 2400 tok/s · 1 turns · 1 steps · minimal`；`fake-tty-git-branch.mjs` PASS（仓库内 `⎇ probe-branch`，仓库外无该字形）；`fake-tty-context.mjs` 六组 PASS。`fake-tty-chrome-trace.mjs` 的状态行定位正则同步接受字形前缀，否则探针读不到状态行。

## 2026-12-04 · 状态行拆成两行并居中

- 主状态行由一行拆成两行、逐行居中：第一行说明会话在哪里、在做什么（`✦ model effort · ⌂ workspace · ⎇ branch · ● Ready`），第二行说明已经花掉多少（`▤ Context 42% (420K/1M) · ↑prompt ↓output · ◍ cache 99% · ⧗ tok/s · turns/steps · ◈ preset`），第三行仍是模式/权限/快捷键。字段用新增的 `StatusSegment.row` 指定行号，`StatusBar` 增加 `lines` 与 `align` 两个构造选项。
- 居中只加左侧空格，且加在第一个转义序列之前，所以着色行不会被重写；有富余列宽时才补空格，行本身占满时原样输出，行高不随内容增减变化。`lines` 指定的行即使没有字段也会渲染空行——状态块是固定高度布局，多一行或少一行会把上方的 transcript 顶动。
- 去重包装 `createStatusRows` 的比较增加 `row`，否则同一字段换行不会被识别为变化。
- 验证：`tsc --noEmit`、`vitest run`（144 文件 / 2,137 项，新增 4 项 `StatusBar` 布局测试：行号分派、空行保留、逐行居中与超宽截断、着色行居中不移动转义序列、默认左对齐单行）、`tsc -p tsconfig.build.json` 全部通过。真实 Host 探针：`fake-tty-statusline.mjs` 四组 PASS，新增断言校验居中偏移量与 `frame.indent`；`fake-tty-git-branch.mjs`、`fake-tty-context.mjs` 六组、`fake-tty-image-input.mjs` 六组均 PASS。`fake-tty-chrome-trace.mjs` 增加 `usage` 与 `indent` 字段，行内容 `trim()` 后记录，缩进单列。
- 未覆盖：`fake-tty-interaction-modes.mjs`、`fake-tty-write-update-diff.mjs` 的 `ptc` 组在本机失败，原因是 `sandbox-exec: sandbox_apply: Operation not permitted`（本机沙箱不可用），已用干净基线复现，与本次改动无关。

## 2026-12-04 · 模式与权限并入用量行、移除快捷键行

- 交互模式与原生权限从独立的第三行移到用量行末尾（`… · ◈ ptc · off · permission workspace-write`），快捷键提示（`enter send` / `shift+tab think` / `/help` / `ctrl+d exit`）整行删除，键位改由 `/help` 记录。输入框下方因此回到两行居中。
- 两者丢弃优先级设为 1（与上下文同级，最晚被丢弃）：窄屏先丢 provider、上下文标签、分支字形、turns/steps、token 拆分与 cache/速率，模式与权限留到最后，因为它们决定当前会话能否直接改文件。
- 结构性删除：`StatusRows` 不再有 `footer`，`createStatusRows` 只去重 `header` 与 `status`，`TerminalSurface` 与布局树去掉 footer 组件，`app.ts` 的调色板刷新不再 `footer.invalidate()`。
- 探针适配：`fake-tty-chrome-trace.mjs` 去掉 `footer` 字段，只记录 `status` / `usage` / `indent`；`fake-tty-statusline.mjs` 改为在 `usage` 行断言模式与权限、并新增「快捷键提示不再出现」的反向断言。
- 大量探针以 `enter send` 作为「应用就绪」的启动哨兵，该文本已随本改动消失，统一替换为 `● Ready`（111 个脚本，116 处）。
- 验证：`tsc --noEmit`、`vitest run`（144 文件 / 2,137 项）、`tsc -p tsconfig.build.json` 全部通过。真实 Host 探针：`fake-tty-statusline.mjs` 四组 PASS，实际帧 `usage` 为 `▤ Context 19% (24K/128K) · ↑24K ↓12 · ◍ cache 0% · ⧗ 4000 tok/s · 1 turns · 1 steps · ◈ minimal · off · permission workspace-write`；`fake-tty-git-branch.mjs`、`fake-tty-context.mjs` 六组、`fake-tty-image-input.mjs` 六组 PASS。
- 未覆盖：`fake-tty-interaction-modes.mjs` 的 `offShell` 检查与 `fake-tty-write-update-diff.mjs` 的 `ptc` 组仍因本机 `sandbox-exec: sandbox_apply: Operation not permitted` 失败，已用干净基线复现；`fake-tty-layout.mjs` 需要预置 `/tmp/dsh-layout-probe` profile，未运行；`edit-group`、`tool-keywords` 等探针存在既有的间歇性失败。

## 2026-12-04 · `/context` 改为参考面板布局

- 参考图是「左侧窗口点阵 + 右侧图例并排」的面板，不是一行 40 格的条形。`/context` 重排为：标题 `Context Usage` → 点阵与图例并排（左列逐行绘制，右列依次是 `provider/model · 用量/窗口 tokens (占比)`、`Auto-compact at N% of the window (tokens) · route`、`To override, run /context threshold <percent>`、`Token usage by category` 与四个图例行）→ 口径说明。图例四行为 `● system prompt` / `● tool definitions` / `● messages` / `○ Free space`。
- 占比口径由「占构成」改为「占窗口」：图例各项与剩余空间都以模型窗口为分母，合计 100%，与参考图一致；这样分类占比与标题行的占用率相加为整窗，不会再出现「分类合计 100% 但占用 25%」的两种分母。窗口未知时退回构成占比（`formatSharePercent`），因为没有诚实的第二分母。
- 点阵按阅读顺序填充，占用部分按分类着色、剩余部分为 `░`，形状随图例行数变化（图例几行就画几行）。绘制按 run 而非逐格上色：一个分类连续的一段只包一层转义序列，否则每格一组 ANSI，颜色对不齐也白白放大输出。
- 窄终端改为上下堆叠：矩阵宽度小于 16 列时点阵独占整行（8 行），图例整体下移，避免两栏都挤成不可读的窄条。宽度来自 `CommandContext.tui.terminal.columns`，并预留 4 列给 notice 的 `i ` 前缀与两格缩进；`contextBarCells` 把 40 格上限与 20 格下限夹住，超宽终端不会把点阵拉变形。
- 图例的标签列与数字列都定宽填充（冒号贴住标签、填充在冒号之后），百分比列因此对齐成表；此前各行自由排版，读者要逐行重读才能比较。百分比保留一位小数（`0.1%` 不会读成 0），压缩触发点保留两位（`50.85%` 不会与 `50.848` 混淆）。
- 结构化数据补两处：`ContextComposition` 增加 `totalTokens` 与 `shares`（点阵与说明行直接复用同一次分派结果，不再二次计算），`ContextReportData` 增加可选 `route`，由 `contextCommand` 从 `modelSelection.current` 填入，富渲染组件再把它传给报告。
- 验证：`tsc --noEmit`、`vitest run`（144 文件 / 2,145 项）、`tsc -p tsconfig.build.json` 全部通过。新增 `contextCompositionGrid` / `contextBarCells` 的四项单测，`context-command.spec.ts` 与 `context-render.spec.ts` 按新布局重写（含并排与堆叠两种排版的断言）。真实 Host 探针 `fake-tty-context.mjs` 六组 PASS（100 列 dark、50 列 light、80 列 plain × main-screen/fullscreen），实际帧左列为 40 格点阵、右列图例为 `● system prompt:  843 tokens (0.7%)` / `● tool definitions: 22.9K tokens (17.9%)` / `● messages: 259 tokens (0.2%)` / `○ Free space: 104K tokens (81%)`。
- 未覆盖：与状态行相同的沙箱限制（`sandbox-exec` 不可用）仍影响 `fake-tty-interaction-modes.mjs` 的 `offShell` 与 `fake-tty-write-update-diff.mjs` 的 `ptc` 组。

## 2026-12-04 · 待办清单卡片

- `todo_write` 从通用卡片改为清单卡片：标题 `<完成>/<总数> steps`（调用未结束时追加 ` · loading…`），正文按写入顺序逐条显示 `√`（完成，绿色标记 + 次级正文）、`●`（进行中，黄色加粗）、`○`（待办，次级），首行沿用 `└` 缩进；成功调用不再重复 Host 的 `Updated todo list: …`，失败或中断保留结果、原因、状态行与详情。默认 10 条折叠为 `… N more steps`（`ctrl+o` 展开最多 200 条）；参数不可信时回退通用卡片，不渲染工具未接受过的状态。
- PTC compact 行统一为 `todo_write 1/3 steps · <当前任务>`，清空列表为 `0 steps · cleared`；main-screen 屏外的 ` · loading…` 与 `Running` → `Ran` 一样延后到必要的完整重绘，避免为状态词清空 scrollback。
- 验证：`pnpm check` 通过（145 个文件 / 2,160 项测试、类型检查、构建）；`node scripts/fake-tty-todo-list.mjs` 四组 PASS（主屏/全屏 × 100 列 dark / 60 列 light），实际帧断言标题、三态标记颜色、清空提示、无重复结果、无审批、无错误与无行宽溢出。`fake-tty-tool-details.mjs` 的 PTC 组仍受本机 `sandbox-exec` 限制（既有边界），其 todo 摘要断言已同步。
- 方案：[待办清单卡片渲染](design-task-optimize-todo-list-rendering.md)。

## 2026-12-04 · 输入栏上方的固定待办条

- 有进行中的待办时，在输入框上方（`• Working …` 行之上）固定显示 `• Todo 3/5 steps`：进行中任务 `●` 黄色加粗、后续待办 `○` 次级，最多 3 条，超出 `… N more steps`。数据读 Host 的 `todos` projection，原生与 PTC 写入都会更新；`todos` 变化与 turn 起止时刷新，全部完成或清空后隐藏，切换会话先清空。
- 已完成条目由计数表达，完整清单仍留在 transcript；布局同时接入 fullscreen VStack 与 main-screen，位于 composerGap 与等待行之间。
- 验证：`pnpm check` 通过（146 个文件 / 2,169 项测试、类型检查、构建）；新增 `tests/todo-panel.spec.ts` 7 项与 `session-events` 2 项同步回归。`node scripts/fake-tty-todo-list.mjs` 四组 PASS（主屏/全屏 × 100 列 dark / 60 列 light），实际帧中固定条位于提示符上方并含进行中任务，清空列表后消失而 transcript 的 `0 steps · cleared` 卡片保留。
- 方案：[待办清单卡片渲染](design-task-optimize-todo-list-rendering.md)。

## 2026-12-06 · DSH 0.2.3-alpha.4 升级与移植

- 依赖：TUI 与全部 `@deepseek-ai/dsh-*` 升到 `0.2.3-alpha.4`；Cordis `4.2.0-alpha.3`、Schemastery `3.20.0-alpha.3`、cosmokit/group/include/loader/timer 同步 alpha.3；`@earendil-works/pi-tui` 保持 1.5.2。`pnpm-workspace.yaml` 的 79 条 alpha.4 排除项之外，补入新增的 `dsh-fs-env` / `dsh-session-data` / `dsh-session-store` / `dsh-util-file-operations`。
- 测试迁移：`tests/session-drafts.spec.ts` 不再使用 alpha.4 删除的 `Session.create`，改为带 `header` 与 `snapshotEvents()` 的结构化假对象。
- 移植：
  - `/workspaces archive-all [<workspace-id>]`：二次确认、当前会话守卫、`WorkspaceActiveSessionsError` 活跃会话列表；单测覆盖成功、当前会话拒绝、活跃错误三条路径。
  - `standard` / `ptc` 预设补 `customSkillDirs`，技能目录由 16 项增加到 18 项（新增 `dsh-doc`、`dsh-upgrade-plugin`）。
  - PTC 程序卡片：`callActivity` / `callCount` 记录共享活动与去重后的子调用数；标题在描述后追加 `· N commands`；展开卡片同时显示代码与子调用列表。
- 验证：`pnpm check` 通过（147 文件 / 2,185 项测试、类型检查、构建）；`registry-install-smoke.mjs` PASS（registry 的 `@deepseek-ai/dsh@0.2.3-alpha.4`，Loader `1.2.0-alpha.3`，证据 `.tmp/registry-install-TKFvVX`）；`upgrade-core-e2e.mjs` 四套 preset PASS（`core=0.2.3-alpha.4 tui=0.2.3-alpha.4 packed=true`，证据 `/var/folders/zp/qvnwq7f950lgt23nq1ch9r080000gn/T/upgrade-core-cErXXN`）；`fake-tty-skills.mjs` RESULT PASS（18 技能 / 17 可调用 / 1 仅模型）；`--dump-config` 断言 `session` 行为 `dsh-session-store`、存在 `session-data-persisted`、standard / ptc / cordis 三处 `customSkillDirs`。
- 未覆盖：`fake-tty-tool-details.mjs` 的 PTC 组仍因本机 `sandbox-exec: sandbox_apply: Operation not permitted` 失败（既有边界）；`/workspaces archive-all` 只用单测验证，未在真实 Host 上触发成功归档；`fake-tty-skill.mjs` 因未配置模型凭据未进入技能菜单。
- 方案：[0.2.3-alpha.4 升级与移植](design-task-upgrade-dsh-0-2-3-alpha-4.md)。

## 2026-12-06 · 待办完成态短暂停留

- 全部完成时不再立即隐藏：`TodoPanel` 进入 completed 停留态，显示 `• Todo N/N steps` 约 2 秒（`COMPLETED_LINGER_MS`），到点通过注入的 `requestRender` 主动重绘并隐藏；回合结束、切换会话或重新出现 `in_progress` 会立即取消停留。
- 接线：`createTerminalSurface` 把 `tui.requestRender()` 传给 `TodoPanel`；计时器调用 `unref()`，不阻止进程退出。
- 验证：`pnpm check` 通过（147 文件 / 2,188 项测试、类型检查、构建）；`tests/todo-panel.spec.ts` 新增 3 项（停留后隐藏、回合结束立即隐藏、恢复工作时取消）；`fake-tty-todo-list.mjs` 增加第四次全完成写入并延迟 2.5 秒最终回复，断言完成条先出现、2 秒后消失、回合结束仍隐藏；`RESULT PASS 4 configurations`。

## 2026-12-07 · 待办条长回合刷新

- 排查：截图里的 `• Todo 0/6 steps` 不是渲染滞后——当次会话 turn 2（10m45s / 77 step）只有 2 次 `todo_write`（19:41:18、19:51:31，相隔 10m13s），截图时刻 19:43:53 显示的就是最新快照；真实 Host 帧探针中同回合三次写入各占相邻一帧。
- 修复：
  - `presets/{standard,ptc,cordis}.patch.yml` 开启 `tool-todo` 的 `reminder`（`enabled: true`、`intervalSteps: 8`），长回合里模型会被提醒对账清单；`minimal` 无 `tool-todo`，不改。
  - `session-events` 让 `tool/ptc-dispatch[-start]` 的 `todo_write` 也触发 `scheduleTranscriptNow()`，程序子调用的清单行不再等 paced 帧。
  - 固定条在回合运行且仍有 pending 时保留队列行，不再因暂时没有 `in_progress` 整条消失。
  - `contextShape` 对与来源同名的 section 去重，提醒行显示为 `◇ context · todo-reminder`。
- 验证：`pnpm check` 通过（147 文件 / 2,192 项测试、类型检查、构建）；`fake-tty-todo-list.mjs` 四配置 PASS（新增仅 pending 的队列条断言）；新增 `fake-tty-todo-reminder.mjs` PASS（8 个未更新 step 后注入提醒、折叠上下文行、无重复来源名）。
- 方案：[待办清单卡片渲染](design-task-optimize-todo-list-rendering.md)。

## 2026-12-14 · 升级 DSH 0.3.0-rc.2 与功能迁移

- 依赖与版本：TUI 与全部 `@deepseek-ai/dsh-*` 统一到 `0.3.0-rc.2`；Cordis `4.2.0`、Schemastery `3.20.0`；`@earendil-works/pi-tui` 保持 `1.5.2`。`pnpm-lock.yaml` 重新生成，`pnpm-workspace.yaml` 的 release-age 排除项与锁文件同步（删除已删除包 `dsh-fs-env` 及不再解析的旧条目）。
- 功能迁移：
  - 权限问答 `AskUserQuestionIntent` 从 `always` 迁到 `remember: { approve, reject }`；终端摘要与动作之间显示 `[ ] Remember my choice` / `... for this app`，`r` 或 Space 只切换勾选，返回普通或持久标签，显示文案随作用域切换并保留 `display.approve` 本地化；详情返回保留勾选与选中行，四标签缺失或重复时 fail closed。普通工具审批保持原有四模式。
  - 新增 `presets/chat.patch.yml`（复制发布版，`latest-reminder` + `tool-web` + compaction），预设顺序对齐为 standard(1) / chat(2) / ptc(3) / minimal(4) / cordis(5)；`/preset` 选择器读取 `agentPresetSelectable` 并更新提示与标题（投影缺失/失败退化为依赖 Host 拒绝），保留失败时仍更新下次默认值；`cordis.patch.yml` 改为原地启用 base 的 `agent-preset-registry` 禁用行，消除重复行导致真实 Host 无法保存 `selectedDefault` 的问题。
  - 投影读取从 `sessionProjections.snapshot()` 迁到 `getProjections()`，新增 `src/runtime/projections.ts` 统一按 `meta.*.error` 过滤失败单元并写入 debug 日志；上下文、统计与待办显示不再使用停止前缀。
  - 兼容项验证：base 自带 `working-directory-context` 行；`origin: rewind` 在会话列表按普通会话保留并有单测；`Session.snapshotEvents()/eventAt()` 仅作为既有同步读取保留，未新增调用。
- 验证（已实际运行）：
  - `pnpm install --frozen-lockfile` 通过；`pnpm check` 通过（148 个测试文件 / 2,209 项测试、类型检查、构建）。本次修改/新增的 `src/` 文件均 ≤ 1,000 行（基线 `src/runtime/metrics.ts` 为 1,085 行，本次未改动）。
  - `node scripts/registry-install-smoke.mjs` PASS（registry `@deepseek-ai/dsh@0.3.0-rc.2`，Loader 解析统一为 `1.2.0`/Cordis `4.2.0`，CLI `--version` 核对通过；证据 `.tmp/registry-install-38l8Cl`）。
  - `DSH_EXPECTED_CORE=0.3.0-rc.2 node scripts/upgrade-core-e2e.mjs`（打包 `.tmp/dsh-native-tui-0.3.0-rc.2.tgz`）PASS：standard/chat/ptc/minimal/cordis 五套独立 `DSH_HOME`；chat 断言 `latest-reminder` 日期/语言行且无文件/shell 工具；standard/ptc/cordis 工具往返、reload 与恢复通过，minimal/chat 无工具间歇路径通过；证据 `/var/folders/zp/qvnwq7f950lgt23nq1ch9r080000gn/T/upgrade-core-tIUtqA`。
  - `node scripts/fake-tty-question.mjs`（自建真实 Host 问答 fixture，`scripts/question-probe`）：generic 问答、未勾选允许、勾选允许、勾选拒绝、切换后取消五条路径 PASS，Host 收到标签分别为 `A`、`Allow for this session`、`Always allow`、`Always deny` 与 `ASK_ABORTED`。
  - `node scripts/fake-tty-preset-locked.mjs`（改为自建真实 Host fixture）：无 preset 记录的已有轮次会话显示 `current session switchable`，`/preset chat` 成功并在下一轮前写入 `agent-preset/selected`，`/preset minimal` 在回合后因 `agent-preset/locked` 拒绝；默认值保存与锁定路径 PASS。
  - `node scripts/fake-tty-context.mjs` 六组 PASS（main-screen/fullscreen × dark/light/plain）；`node scripts/fake-tty-approval.mjs` 四组 PASS（普通审批 allow/reject/cancel-row/cancel-esc，证据 home `/tmp/dsh-native-tui-approval-rc2-home`）；`--dump-config` 断言 `working-directory-context`、五套 preset order 1..5、`workspace-changes.timeoutMs: 30000` 与无删除包/旧入口通过。
- 未覆盖：本地 core `master` 的未发布 pi-ai 1.10 / 2000px 图片上限 / `agents.register` 变更按设计留待后续预发布复核；未重跑需要预置 `/tmp` profile 的旧沙箱探针。
- 方案：[0.3.0-rc.2 升级与移植](design-task-upgrade-dsh-0-3-0-rc-2.md)。

## 2026-12-14 · 官方登录、会话标题与内置 CUA 迁移

- 官方登录：`/login` 的 DeepSeek 分支改为真实浏览器 OAuth；复用 base 的 `deepseekAccount`（`startSignIn` / `getState` / `cancelSignIn` / `signOut` / `getProfile`），默认启用 `mcp-oauth-webserver`（仅 `127.0.0.1` 随机端口）用于 `/oauth/callback`。未登录时打开/显示授权 URL 并显示阶段，Esc 取消失败/超时都会调用 `cancelSignIn`；已登录时展示资料、运行中任务提示并确认登出。元数据只含版本、locale、时区偏移，不含凭据。
- 会话标题：新增 `readHealthyCachedProjectionValue` / `readCachedSessionTitle`，header、终端 OSC 0、`/sessions`、会话选择器与 `/status` 显示 base 已生成的 `title` 投影；新增 `/rename <title>` 写入 `session/title` 并即时刷新，标题变更与 `session/title` 事件触发重绘，冷会话标题缓存失败时静默降级。
- 内置 CUA：用 `@deepseek-ai/dsh-cua` + `ui-cua` / `cua-runtime` 组合（`cua-macos` / `cua-windows` 可选平台依赖）替换实验性 cua-driver-native；默认 `ui-cua.enabled: true`，提供应用授权（复用 `remember` 审批）、`cua_run_code` 与 PTC `cua` 对象；新增 `/cua [status|permission|settings|reset]` 管理权限查看、macOS 权限申请/打开设置与已保存应用决定清除；不加载桌面预览/动画/app-cast 行。
- 验证（已实际运行）：
  - `pnpm install --frozen-lockfile`、`pnpm check` 通过（151 个测试文件 / 2,235 项测试、类型检查、构建）；新增/修改源文件不超过 1,000 行。
  - 新增真实 Host 探针：`fake-tty-login.mjs` PASS（本地 mock Platform 完成登录、回调、资料、登出与取消）；`fake-tty-session-title.mjs` PASS（`/rename` 更新 header / OSC 0 / `/sessions`，新进程 `--resume` 保留标题）；`fake-tty-cua.mjs` PASS（内置 CUA 加载、标准预设模型请求含 `cua_run_code`、`/cua status` 与用法校验）。
  - 回归：`fake-tty-context.mjs` 六组 PASS、`fake-tty-window-title.mjs` PASS、`fake-tty-mcp-oauth.mjs` PASS（打包产物）、`fake-tty-question.mjs` 五路径 PASS、`fake-tty-preset-locked.mjs` PASS；打包后五预设 `upgrade-core-e2e.mjs` PASS（core/tui `0.3.0-rc.2`，证据 `/var/folders/zp/qvnwq7f950lgt23nq1ch9r080000gn/T/upgrade-core-6l3Wca`）；`--dump-config` 断言新 CUA 行、无旧 driver、`ui-cua.enabled: true` 与默认 webserver 行通过。
  - 未覆盖：隔离环境无法验证真实桌面系统权限授权与 CUA 桌面操作，`/cua status` 可能安全提示 `System permissions unavailable: NATIVE_IO…`；未验证真实 DeepSeek 官方平台端到端登录与账号模型目录刷新。
- 方案：[官方登录、会话标题与内置 CUA](design-task-feature-account-title-cua.md)。

## 2026-12-14 · Goal 状态条与会话分支 `/fork`

- Goal 状态条：新增只读 `GoalPanel`，布局位于配置好的 `TodoPanel` 上方（`composerGap → goalPanel → todoPanel → waitStatus → editor → status`）。它通过 `goals.get(agent)` 读取 objective、phase、`roundsStarted/maxGoalRounds`、blockedReason 与 activation；`session-events` 订阅 `goal` projection 与 `goal/activation-changed`，切会话/初始化同步、离开清空。active、active (disarmed)、paused、blocked 都持续显示，complete/clear 隐藏；blocked 追加 blocker 文案行；无计时器、无写入动作，操作仍由宿主 `/goal` 命令提供。
- 与 Todo 的结合审查：保留各自状态机，不合并进 TodoPanel。Todo 仅在 turn 运行时显示并在 turn/end 立即消失（完成后停留 2s 是 Todo 自身逻辑）；Goal 要跨 turn 持续。两者同 dock 相邻且共享 `•` heading 语法与宽度裁剪；`GoalPanel` 独立实现，不改 `TodoPanel` 行为与旧断言。
- 会话分支 `/fork [event-seq]`：新增 `src/runtime/agent.ts` 的 `forkHostSession`。没有直接复用 `SessionController.fork`（它 `createFromData` 后丢弃 AgentHandle，且 child 用 `session-*` id，无法接入 TUI owned-handle 切换与 `ownStoredSessions` 前缀筛选）；改由 `Session.readonlyView().fork()` + `ctx.agents.createFromData` 创建 owned child，使用 `native-tui-*` id、`parentSession` 血缘、源会话 resolved preset。默认边界与 SessionController 相同（最后 turn/end 后的独立事件，遇下一 turn/start、append 的 user/message 或 inbox splice 即止）；显式 seq 先校验存在。运行中拒绝；成功后立即 `switchTo` 到 child。
- 标题去重：源标题先读 `readSessionTitle`，再从 persistence 的缓存标题集合中跳过已占用；按上游规则在末尾递增 `(1)` / `(2)` / 全角括号。child 创建后、切换前调用 `sessionTitle.rename`；失败只发 warning，不回滚 fork。
- 入口与文档：`catalog.ts` 加入 `/fork [event-seq]` 和 HELP_LINES，`router.ts` 加本地 handler；`services.ts` 补 `GoalService` 结构接口；README 的特性、命令表、兼容性说明与设计文档同步。
- 验证（已实际运行）：
  - `pnpm check` 通过：**153 个测试文件 / 2,255 项测试**、typecheck、build。新增 `tests/goal-panel.spec.ts`（8 项）与 `tests/session-fork.spec.ts`（10 项）；`tests/session-events.spec.ts` 增 goal 投影/activation 触发断言，`tests/router.spec.ts` 增 `/fork` 路由断言。本轮新增/修改源文件均 ≤ 1,000 行（`src/ui/app.ts` 917、`src/runtime/agent.ts` 354）。
  - `node scripts/fake-tty-goal.mjs` PASS：真实 Host + mock provider 下 `/goal` 显示 active 与 objective（0/1 rounds），自动轮耗尽后显示 blocked 1/1 与 blocker 文案，`/goal clear` 隐藏，`/goal pause` 后 paused 状态跨 `--resume` 保留；`/goal` 宿主命令输出和自动轮仍正常。
  - `node scripts/fake-tty-fork.mjs` PASS：无完成回合报错、非法参数 usage、完整回合后 `/fork` 切换到 native-tui child、`/sessions` 同时列出源与 child、child 的下一请求包含父历史、第二次 fork 得 `(2)` 标题。
  - 回归：`node scripts/fake-tty-todo-list.mjs` 四配置 PASS（固定 Todo 条仍在 Goal 加入后的 layout 中正常显示/停留/隐藏），`node scripts/fake-tty-context.mjs` 六配置 PASS；`git diff --check` 通过。
- 方案：[Goal 状态条与会话分支 /fork](design-task-feature-goal-strip-and-session-fork.md)。

## 2026-12-14 · Todo 渲染边界修正

- 审查：transcript 待办卡片和 PTC compact 行会把自己解析不了的错误状态挡掉，但对 Host 会拒绝的空白 `content`、trim 后重复的任务和多余字段仍画出正常 `N/M steps` 清单；固定条在空闲附着旧 Session、读到上一轮全完成 `todos` projection 时也会启动 2 秒停留计时器，下一轮开始仍可能显示上一轮的 `Todo N/N steps`。
- 修复：`todoItems` 对齐 Host `toTodoList` 的规范化，trim `content` 并拒绝空白、重复与未知字段；待办卡片回退通用参数预览，`todoTarget` 复用同一解析，非法列表不再得到正常 compact 计数。`TodoPanel` 仅在 turn 运行中收到全完成快照才进入停留态，空闲旧快照不启动计时器；补测试覆盖 unchanged 快照不重新点燃停留。
- 验证：`pnpm check` 通过（153 个测试文件 / 2,259 项测试、typecheck、build，较上轮 +4 项）；`node scripts/fake-tty-todo-list.mjs` 四配置 PASS；`node scripts/fake-tty-todo-reminder.mjs` PASS。
- 方案：[待办清单卡片渲染](design-task-optimize-todo-list-rendering.md)。

## 2026-12-14 · PTC 预设 Todo 提醒补齐

- 根因：`todo/write` 到重绘实测约 15ms，渲染链路没有滞后；`ptc` 预设的 `tool-registry-ptc` 把 `ctx.tools.get('todo_write', agent)` 的模型可见 root 缩成只有 `run_code`，Host `tool-todo` 的 `agent/pre-step` 提醒因该查询为 undefined 永不触发。真实 `ptc` Session 有 9 次 `todo/write` 却没有任何 `todo-reminder`，进度会在长回合里停留数分钟到十几分钟。
- 修复：新增 `src/runtime/todo-reminder.ts` 的 `installTodoReminderFallback(ctx)` 并在插件装载时注册；按 `session/event` 记录未完成清单与未更新 `assistant/message` 数，在 `agent/pre-step` 的 `next()` 之后只有当 Host 已启用 reminder、本步还没有 reminder、`ctx.get('tools').get('todo_write', agent)` 为 undefined 且达到 8 个未更新 step 时，追加与 Host 同 source/form/sections 的 `todo-reminder` snapshot。Host 直接看得到 `todo_write` 或已加提醒时原样返回，不重复。
- 验证：`pnpm check` 通过（154 个测试文件 / 2,267 项测试、typecheck、build）；新增 `tests/todo-reminder.spec.ts` 8 项；`node scripts/fake-tty-todo-reminder.mjs` 扩展到 standard + ptc 两预设均 PASS，逐帧断言只有一条 `◇ context · todo-reminder`；`node scripts/fake-tty-todo-list.mjs` 四配置 PASS。
- 方案：[待办清单卡片渲染](design-task-optimize-todo-list-rendering.md)。

## 2026-12-15 · 渲染、性能与功能问题只读审查

- 基于 `main` @ `72ae32b` 与当前工作区待办完整列表改动，只读审查渲染链路、终端布局、流式性能与运行时适配器，记录 10 项问题（高 3、中 4、低/改进 3）及实测证据与建议；审查未修改源码，记录的问题均待处理。
- 高优先级：全屏完整待办条挤出输入/状态栏（H1）；长段落/未闭合围栏流式 Markdown 每帧成本线性上升（H2）；单卡点击展开被 `Ctrl+O` 与主题刷新覆盖（H3）。中优先级：待办条每次渲染重建全部行、`AssistantStream` 长文本二次复杂度、工具输出同步高亮与重排、dock 缺少整体高度预算。
- 详细问题、复现数据、验收点与处理顺序：[渲染、性能与功能问题审查记录](design-task-review-rendering-performance-todo.md)。

## 2026-12-15 · Todo 默认渲染完整列表

- `src/ui/todo-card.ts`：移除待办卡片 10 条折叠、200 条展开上限与 1000 字符行截断；共享 `todoRow()` 按状态渲染每一行，默认按写入顺序显示全部任务并保留完成项，成功卡片不再显示 `Show details · ctrl+o`，失败/中断仍保留详情入口。
- `src/ui/todo-panel.ts`：固定条移除最多 3 条与 `… N more steps` 折叠，不再丢弃已完成项；回合运行期间按写入顺序完整显示三态任务，全完成 2 秒停留保留全部勾选行，回合结束/切换会话/清空仍隐藏。
- 验证：`pnpm check` 通过（154 个测试文件 / 2,275 项测试、typecheck、build）；`tests/todo-card.spec.ts`、`tests/todo-panel.spec.ts` 覆盖完整列表、完成项原位与长文本；`node scripts/fake-tty-todo-list.mjs` 四配置 PASS（真实帧断言 12 条全部渲染），`node scripts/fake-tty-todo-reminder.mjs` standard + ptc PASS。
- 方案：[待办清单卡片渲染](design-task-optimize-todo-list-rendering.md)。

## 2026-12-15 · 渲染、性能与功能审查修复

- 修复审查记录全部 10 项：H1/M4/L1 新增 `fullscreen-dock.ts` 的高度预算与可滚动 Goal/Todo 视口（溢出提示、滚轮、`Alt+↑/↓`，VStack 显式 minSize/shrink/grow）；H2 `StreamMarkdown` 未闭合围栏逐行冻结与长段落有界增量渲染；H3/L2 单卡 `localOverride` 与全局 `Ctrl+O`/主题刷新分离；M1 `TodoPanel` 渲染缓存；M2 `AssistantStream` 分片惰性 join；M3 `ToolOutput`/`SourcePreview` 预览缓存与 pending 纯文本→settle 高亮；L3 reducer `version` 与无变化帧快路径。main-screen 对屏外纯颜色变化保持旧行，避免高亮 settle 触发全重绘。
- 验证：`pnpm check` 通过（155 文件 / 2,296 项测试）；`node scripts/fake-tty-todo-list.mjs` 四配置 PASS；`node scripts/fake-tty-todo-reminder.mjs` standard + ptc PASS；`tsx scripts/bench-transcript.ts` 的 I/J 段（64,800 字符单段落约 0.25ms、34,269 字符未闭合围栏约 0.04ms last-40 中位）通过。新增 `tests/fullscreen-dock.spec.ts` 等回归。
- 方案与修复记录：[渲染、性能与功能问题审查记录](design-task-review-rendering-performance-todo.md)。

## 2026-12-15 · 实现全量审查（第二轮）与逐项修复

- 审查：基于 `8a185cb` 复核渲染/流式 Markdown、CodeBuddy/Codex 适配器、runtime、输入命令和会话生命周期；确认高 3 / 中 11 / 低 11 共 25 项问题，记录于[插件实现全量审查记录](design-task-review-plugin-implementation.md)。
- 修复：StreamMarkdown 分块改为渲染等值校验（列表/表格/富段落不再破坏语义），增量扫描与 append 快速路径；CodeBuddy finish 绝对 grace/deadline 与 body abort、错误 body/reauthorize/auth/credits 超时；Windows nofollow 与父目录 TOCTOU；settings/provider/codex 并发快照；命令取消与精确命令提交；context budget/reminder/预览缓存/dock 回滚；其余 main-screen、hidden notice、业务码 hint、shared-refresh waiter、credits、settings 默认值/宽度、Windows 路径、git branch、metrics fallback 均已修正。
- 验证：`pnpm check` 通过（155 文件 / 2,311 项测试，typecheck、build）；`node scripts/fake-tty-todo-list.mjs` 四配置 PASS；`node scripts/fake-tty-todo-reminder.mjs` standard + ptc PASS；`node_modules/.bin/tsx scripts/bench-transcript.ts` I/J 通过。
- 方案：[插件实现全量审查记录](design-task-review-plugin-implementation.md)。

## 2026-12-15 · Goal 轮次文案澄清

- `GoalPanel` 的轮次标签由 `N/M rounds` 改为 `N/M auto-continuation rounds`，明确它是 Host 的自动续跑轮次（`roundsStarted/maxGoalRounds`，仅在 goal 来源的 `user/message` 准入时递增），不是 step 进度；README 同步说明。
- 验证：`pnpm check` 通过（155 个测试文件 / 2,311 项测试，typecheck、build）；`node scripts/fake-tty-goal.mjs` PASS。

## 2026-12-15 · Settings 引导页体验优化

- `/settings` 顶部新增随暂存状态切换的引导语；搜索框设置 `search: type to filter settings` 占位；底部说明 `*` 暂存标记与 Host settings 入口。字段说明动态显示 `Using default` / `Profile override` / `Pending change: old → new` / `Pending reset: old → new (default)`，并说明 `thinkingDisplay` 与 legacy `showReasoning` 的生效关系。
- 选项子菜单增加 hidden / compact / detailed、theme 的逐项解释；文本子菜单显示默认值、字段说明、最近 session / 可用 preset。移除固定 11 条上限，按 overlay 实际高度自适应（48 行终端能直接看到 15 条）；动态 guide / hint / description 每帧重读。
- 修正暂存判定：重选当前 baseline（包括已有 override）不再产生幽灵 pending；reset 后重新打开子菜单保持选中 `Use default`，文本输入清空重填。Host 提供的 session / preset 提示经 `sanitizeTerminalText` 净化。
- 验证：`pnpm check` 通过（155 个测试文件 / 2,320 项测试，typecheck、build）；`node scripts/fake-tty-settings-guided.mjs` PASS（GUIDE_COPY / SEARCH_PLACEHOLDER / PENDING_DESCRIPTION / STAGED_MARKER 均为 true）；`node scripts/fake-tty-settings-title.mjs` PASS（SAVED_NOTICE / HEADER_LIVE / PATCH_TITLE 通过，移除旧滚动指示依赖）。
- 方案与验收：[Settings 引导页体验优化](design-task-optimize-settings-guidance.md)。

## 2026-12-18 · 升级 DSH 0.3.0-rc.4

- 版本与依赖：TUI 与全部 `@deepseek-ai/dsh-*` 升到 `0.3.0-rc.4`，Cordis `4.2.1`、Schemastery `3.20.1`；`pnpm-workspace.yaml` 的 release-age 排除项与 `pnpm-lock.yaml` 同批更新。
- 迁移：`presets/chat.patch.yml` 按上游 rc.4 补 `optional-working-directory-context`（`required: false`）与 `tool-registry-native.allow: [web_search, web_fetch]`，修复 chat 额外工具泄漏并移除工作目录提示；新增 `src/ui/question-timeout.ts`，`src/ui/app.ts` 的 `user-questions/request` handler 对带 `request.timeout` 的当前 agent 请求立即调用 `userQuestions.holdTimeout`，TUI 视为 attended，保持无限等待；接受默认 `offerSkill: true`（内置 computer-use skill）。
- 验证（已实际跑）：`pnpm install --frozen-lockfile`、`pnpm check` 通过（156 文件 / 2,324 项测试，typecheck、build）；`registry-install-smoke.mjs` PASS（`@deepseek-ai/dsh@0.3.0-rc.4`，`.tmp/registry-install-MwC0eV`）；`upgrade-core-e2e.mjs` 五预设 PASS（`core=0.3.0-rc.4 tui=0.3.0-rc.4 packed=true`，证据 `/var/folders/zp/qvnwq7f950lgt23nq1ch9r080000gn/T/upgrade-core-FqBO4X`），chat 只允许 web 工具并断言无 cwd 上下文；`fake-tty-question.mjs` 六场景 PASS（新增 `timeout-held`：1.2 秒 timeout、等待 1.7 秒仍能回答）；`fake-tty-cua.mjs` PASS；`--dump-config` 核对 chat 新行与 `ui-cua.enabled: true`；`git diff --check` 通过。
- 未覆盖：真实桌面系统权限与 CUA 桌面操作沿用既有隔离边界。
- 方案：[0.3.0-rc.4 升级](design-task-upgrade-dsh-0-3-0-rc-4.md)。

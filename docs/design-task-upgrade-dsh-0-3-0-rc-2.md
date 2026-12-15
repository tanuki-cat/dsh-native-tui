# DSH 0.3.0-rc.2 核心更新与 dsh-native-tui 适配迁移设计

> 2026-12-14 制定。升级前基线为 `main`（`94bca3b`），插件与依赖为 `0.2.3-alpha.4`；目标发布为 `0.3.0-rc.2`。
> [上游版本对比](https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.2.3-alpha.4...dsh-v0.3.0-rc.2)

## 结论

- 本轮从 `0.2.3-alpha.4` 跨到 `0.3.0-rc.2`，发布 tag 相对 alpha.4 有 **833 个提交**、6,820 个文件变更（+209,133 / −124,390）；但终端插件真正需要改代码的只有三处：**审批 `remember` 契约替换 `always`**、**新的 `chat` 预设与预设可切换语义**、**投影读取 API 从 `snapshot()` 迁到 `getProjections()`**，外加依赖、锁文件与发布版本对齐。
- **唯一会让现有源码直接编译失败的破坏性变更是 `AskUserQuestionIntent.always` 被 `remember: { approve, reject }` 取代**：`src/ui/question-approval.ts:21` 与 `tests/question-approval.spec.ts:10` 直接引用旧字段。必须同时改 UI 交互，不能只改成类型兼容。普通工具审批（`approval/request`）没有 `remember`，保持现有行为。
- **没有包引用失效**：本仓库 `src/`、预设、`cordis.patch.yml` 与 `package.json` 引用的 65 个 `@deepseek-ai/*` 名字在 rc.2 全部存在；8 个被删除的包都没有被本仓库引用。唯一需要清理的是 `pnpm-workspace.yaml:35` 中已删除包 `@deepseek-ai/dsh-fs-env` 的 release-age 排除项。
- **核心语义变化需要跟随而不能沿用旧假设**：`sessionProjections` 快照新增 `meta` / `error`，原 `snapshot()` 已标记 deprecated；`agent-preset-registry` 允许“日志没有记录 preset 的会话”在任意轮次后仍可切换，直到以已记录 preset 启动过轮次；base 组合新增 `working-directory-context` 行；`SessionOrigin` 新增 `rewind`；工具/技能/说明的 `environment` 字段统一改名为 `host`。
- **建议本轮迁移三项功能**：审批记住选择（必需）、`chat` 预设及顺序对齐（功能对齐 Web/SDK 预设）、预设选择器读取 `agentPresetSelectable` 并更新提示。Web/Desktop 的自动电脑操作、DeepSeek 聊天记录导入、sidechat、device hub、app cast、远端执行主机等都不进入本轮 TUI 范围。
- **版本口径要分开**：npm `latest` / `next` 的 `0.3.0-rc.2` 来自发布 tag `dsh-v0.3.0-rc.2`（`3c8592f541`）；本地 `deepseek-harness` 的 `master`（`5cbf6b8d61`）比该 tag 多 40 个提交，版本号仍是 `0.3.0-rc.2`，但包含尚未发布到 npm 的 pi-ai 1.10.0、2000px 图片默认上限、`agents.register` 迁移等。升级依赖以发布 tag/npm 为准，同时保留对这些未发布变更的前向兼容验证。

## 版本口径与事实基线（2026-12-14 核验）

| 事实 | 结果 |
| --- | --- |
| 发布版本 | npm `@deepseek-ai/dsh` 的 `latest` / `next` 均为 `0.3.0-rc.2`（`alpha` 为 `0.3.0-alpha.1`）；`@deepseek-ai/dsh` 于 2026-12-14T08:54Z 发布，子包集中在 08:29–08:54Z |
| 上游发布 tag | `dsh-v0.3.0-rc.2` → `3c8592f541`（2026-12-14 15:17 +0800）；到 `dsh-v0.2.3-alpha.4` 为 833 个提交（非合并 619 个）、6,820 文件、+209,133 / −124,390 |
| 本地 core 工作区 | `master` → `5cbf6b8d61`（15:48 +0800），比 release tag 多 40 个提交（相对 alpha.4 为 873 个提交、6,902 文件、+210,641 / −124,864）；`package.json` 版本仍为 `0.3.0-rc.2` |
| 发布包与 master 差异 | npm `dsh-llm-pi-ai@0.3.0-rc.2` 依赖 `@earendil-works/pi-ai ^1.9.0`，tag 同为 `^1.9.0`；master `HEAD` 已升到 `^1.10.0`，并新增 3 份 rc.2 upgrade guide。不要把这些 master-only 变更当成已发布契约 |
| 新增 / 删除包 | 相对 alpha.4 新增 16 个包名（`dsh-working-directory-context`、`dsh-latest-reminder`、`dsh-sdk-preset`、`dsh-exec-host*`、`dsh-fs-exec-host`、`dsh-tool-exec-host`、`dsh-cua-animations`、`dsh-app-cast`、`dsh-device-hub`、`dsh-host-environment`、`dsh-client-ui-device-info/exec-host/slot-inspector` 等）；删除 8 个：`dsh-client-ui-environment`、`dsh-cua-bundle`、`dsh-environment*`（4 个）、`dsh-tool-environment`、`dsh-fs-env` |
| Cordis / Schemastery | Core vendor 版本 `@deepseek-ai/cordis 4.2.0`、`@deepseek-ai/schemastery 3.20.0`（均已从 alpha 转为 npm `latest`）；`cosmokit 1.10.0`、`cordis-plugin-group/include/loader 1.2.0`、`timer 1.3.0`。当前插件为 Cordis `4.2.0-alpha.3`、Schemastery `3.20.0-alpha.3` |
| Node | `^24.22.3 \|\| >=26.13.1` 未变；CI / release 无需改 Node 版本 |
| 上游升级指南 | tag 中相对 alpha.4 的新指南：`v0.3.0-alpha.1/client-ui-rewind-removed`、`v0.3.0-rc.1/cua-bundle-retired`、`v0.3.0-rc.2/cua-native-cleanup`；另有补录的 `pi-ai 1.9.0` 目录说明。master-only 指南：`agent-testing-register`、`pi-ai-1-10-model-catalog`、`pi-image-dimensions` |
| 本仓库引用核验 | 65 个 `@deepseek-ai/*` 名字全部存在；`pnpm-workspace.yaml` 的 91 条 release-age 排除中只有 `dsh-fs-env@0.2.3-alpha.4` 对应已删除包；`cordis.patch.yml` 的 23 个直接覆盖行 id 在 rc.2 base 中仍存在 |
| 当前 profile 组合 | 测试/真实 profile 使用 `['@deepseek-ai/dsh-base', 'dsh-native-tui']`（例如 `scripts/fake-tty-statusline.mjs:51`、`scripts/upgrade-core-e2e.mjs:176`）；不加载 `dsh-web-app`、`dsh-cua-bundle` 或 exec-host 插件 |
| 当前测试基线 | `AGENTS.md` 记录 147 个测试文件 / 2,188 项测试；本设计未执行升级后的检查 |

### 发布版 rc.2 的核心更新摘要

- **执行环境统一改名执行主机**：`dsh-environment*` 系列删除并替换为 `dsh-exec-host*` / `dsh-fs-exec-host` / `dsh-tool-exec-host`；工具定义与执行字段 `environment` → `host`；错误码 `ENVIRONMENT_UNSUPPORTED` / `ENVIRONMENT_UNAVAILABLE` → `HOST_UNSUPPORTED` / `HOST_UNAVAILABLE`；会话事件 `workspace-root/change` 的可选字段 `environment` → `host`，旧日志仅读取 `cwd` 的消费者无变化。
- **预设与上下文**：Web/SDK 新增 `chat` 预设（`preset-chat`，order 2；`ptc` / `minimal` / `cordis` 顺序顺延为 3/4/5）；新增 `dsh-latest-reminder`（chat 预设按轮追加日期/星期/平台/语言快照）；新增 `dsh-working-directory-context` 并加入 `dsh-base`，把目录运行时上下文从 `dsh-working-directory` 拆出；`workingDirectoryEnvironment` 投影改名为 `workingDirectoryHost`；`agent-preset-registry` 新增 `agentPresetSelectable` 投影与 `composed` Remote，未记录 preset 的会话可继续选择预设，已记录并在其下启动过轮次的会话以 `agent-preset/locked` 拒绝切换；`agent-loop` 删除声明式启动 `agents` 配置（旧 profile 只是警告并忽略）。
- **审批与问答**：`AskUserQuestionIntent` 的 `approval.always` 改为 `approval.remember: { approve, reject }`，Web 审批卡增加 “记住我的选择 / 记住对此应用的选择” 复选框，按勾选状态返回普通或持久选项标签；Host 校验 4 个标签互不重复且都在 `options` 中。
- **会话与投影**：`SessionOrigin` 新增 `rewind`（旧 v4 读取器会拒绝该头部）；Session 格式版本仍为 V4；`SessionProjections` 新 API `getProjections()` 取代 deprecated 的 `snapshot()`，快照增加 `meta` 与可恢复的 `error`，某个投影单元抛错时停在该单元已接受的前缀而不是拖垮其他键；`Session.snapshotEvents()` / `eventAt()` 被标记 deprecated（保留但新调用被禁止）；`session-data` 状态注册、缓存恢复与 `toolHistory` / `requestHeader` / `requestContext` 改由 `sessionData` 状态承载。
- **模型与适配器**：published rc.2 把 `@earendil-works/pi-ai` 从 `^1.8.0` 升到 `^1.9.0`（目录移除 22 个模型 ID、新增 55 个，部分 OpenRouter 容量/推理档变化）；`llm-pi-ai` 新增图片请求 token 定价与 Anthropic 会话中系统消息/工具变更能力字段；DeepSeek 账号请求头与 `openChatHistoryExport` 导出接口新增。master-only 还有一个后续 1.10.0 升级（再移除 39 个模型 ID，缺失图片宽高上限默认 2000px）。
- **Web/Desktop 侧新功能（不进入 TUI）**：DeepSeek 聊天记录导入（`dsh-deepseek-chat-import`）、sidechat、app-cast / CUA 动画 / frame-forwarding、device-hub / device-info、远端连接、自动电脑操作移入内置 `ui-cua` 配置、`@deepseek-ai/dsh-sdk-preset`。`client-ui-rewind` bundle 与 `cua-bundle` 已退役（本仓库均未引用）。
- **插件与 MCP**：`PluginManager.listBundles(options?: { names })` 支持按名字筛选，plugin-market 按需注解；MCP manager/client/resources 包无 Host 源码变化（仅文档与版本更新）；`dsh-session-reference` 新增浏览器安全 `./grammar` 入口并内部改用 `getProjections`。`dsh-skill` / `tool-skill` 的 `environment` 字段改为 `host`，`SkillSummary` 新增可选 `resourceBase.host`；子代理 provider 内部契约改为 `continuable` 标记，`listDescendants()` 对外签名未变。

## 适配影响清单

| 变化 | 对 dsh-native-tui 的影响 | 决策 |
| --- | --- | --- |
| `AskUserQuestionIntent.always` → `remember` | `src/ui/question-approval.ts:21` 编译失败，且旧 UI 没有记住开关；CUA 应用授权现在通过 `remember` 提供 “Always allow / Always deny” | **必须改代码**：见“功能迁移 1” |
| 全部 `@deepseek-ai/dsh-*` 版本、Cordis/Schemastery | 当前依赖与 lock 仍是 alpha.4 / Cordis alpha.3；profile 加载与 peer 校验需要同一版本族 | **必须改依赖并重新生成 lock**：见“实施步骤 1” |
| `sessionProjections.snapshot()` deprecated、新增 `getProjections()` / `meta` / `error` | 4 处调用（`src/runtime/agent.ts:88,163`、`src/runtime/context-reading.ts:93`、`src/ui/app.ts:312`）仍能运行但已过时；单元出错时旧代码会把前缀值当最新值展示 | **迁移到 `getProjections()` 并过滤出错键**：见“功能迁移 3” |
| 新增 `chat` 预设、预设 order 顺延；`agentPresetSelectable` | 当前只剩 4 套预设，且 `/preset` 提示写着 “blank current session”（`src/ui/commands/workspace-files.ts:73`），与新的未记录会话语义不一致 | **迁移 `chat` 预设与 `/preset` 提示/状态**：见“功能迁移 2” |
| base 新增 `working-directory-context` 行；`workingDirectoryEnvironment` → `workingDirectoryHost` | 插件不读取旧投影名，也不禁用新行；目录上下文由 base 自动提供 | 无需改代码；`--dump-config` 与探针验收 |
| `SessionOrigin` 新增 `rewind`；V4 格式不变 | `src/runtime/session-list.ts:65` 只排除 `subagent`，`rewind` 会话按普通会话处理；TUI 自己没有 rewind 写入口 | 无需改代码；补回归/兼容说明 |
| 工具 / 技能 / 指令 / 事件 `environment` → `host`、错误码 `HOST_*` | 本仓库源码不读取这些字段，也不匹配 `ENVIRONMENT_*`；`src/runtime/deliverables.ts:99` 只读 `workspace-root/change.cwd` | 无需改代码；`grep` 残留检查与文档说明 |
| `agent-loop` 忽略 `agents` 配置 | TUI 通过 `ctx.agents.create/resume` 创建/恢复 Agent（`src/runtime/agent.ts:225,280`），profile 不写 `agents:` | 无需改代码；兼容性文档提示旧 profile 的 `agents:` 会警告并被忽略 |
| `Session.snapshotEvents()` / `eventAt()` deprecated | 插件大量使用同步日志读取（transcript、metrics、bundle、deliverables、interaction-modes）；rc.2 仍保留，不是阻断项 | **本轮不全面迁移**；新增代码不得使用，记录为技术债；投影读取优先 |
| `PluginManager.listBundles(options?)` | 本地 `PluginManagerService` 的 `Pick` 仍兼容，`/plugins` 无参调用合法 | 无需改代码 |
| 子代理 provider 改为 `continuable`；`listDescendants` 不变 | TUI 只消费 `subagents.listDescendants/listChildren`；`/agents` 字段未变 | 无需改代码 |
| `skill` 的 `host` / `resourceBase.host`；`session-reference/grammar` | TUI 的 `skills.list({ cwd, scope, signal })` 不传环境参数；引用候选文本由 Host 返回 | 无需改代码 |
| `pi-ai 1.9`（发布） / `1.10`（master-only）目录变化；图片默认上限（master-only） | `/model`、`/provider models` 读取 Host 动态目录，不写死模型；已有目录外 warning | 无需改代码；补 missing-catalog 回归与文档说明；`requestImageMaxDimension` 可通过 profile patch / `/settings host` 调整 |
| 已删除包 `dsh-fs-env` 等；`client-ui-rewind` 退役 | 源码/预设无引用；仅 `pnpm-workspace.yaml:35` 有过期排除项 | 清理排除项，重新生成 lock |
| Web-only 功能：聊天记录导入、sidechat、device hub、app cast、远端执行主机、CUA 组合包 | TUI profile 只挂 base，不包含这些包；无对应终端入口 | **非目标**，列入非目标与后续议题 |

## 功能迁移设计

### 1. 审批记住选择（`remember` 复选框）

**上游契约**：Approval 意图只有两个决定动作——`reject` 与 `approve`；可选 `remember: { approve, reject }` 表示“记住我的选择后”分别返回的原始选项标签。`ask()` 在 Host 侧校验四个标签（`approve`、`reject`、`remember.approve`、`remember.reject`）互不重复且都存在于 `options` 中。没有 `remember` 时不得显示或返回第三个持久动作。

**终端交互**：

1. 有 `intent.remember` 时，在审批摘要与操作列表之间增加一行复选框：
   - 无 `subject`：`[ ] Remember my choice`；
   - 有 `subject`（例如 CUA 应用授权）：`[ ] Remember my choice for this app`。
   - 勾选状态用 `[ ]` / `[x]` 表示，`r` 或 `Space` 切换；提示行补充 `r toggle remember`。切换只更新勾选与本次决定的作用域，**不提交**，也不改变当前选中的拒绝/允许行。
2. 操作列表仍为两项 + 查看详情：
   - 默认选中拒绝行（fail closed 不变），编号 1 = 拒绝、2 = 允许；`↑/↓` 或数字键选择，`Enter` 确认，`Esc` 取消。进入 `View full request details` 再返回时保留当前勾选与选中行，不重置为未勾选。
   - 未勾选时，拒绝返回 `intent.reject`、允许返回 `intent.approve`；勾选后分别返回 `intent.remember.reject` 与 `intent.remember.approve`。显示文案对应当前作用域：拒绝使用当前答案选项标签；允许在存在 `display.approve` 时沿用本地化文案，否则使用当前答案选项标签。这样 CUA 会话级授权与持久授权都不会冒充单次授权。
3. 没有 `intent.remember` 时保持现有两行动作，不显示复选框，不生成任何 `always` 行。普通工具审批 `showApproval()`（`src/ui/dialogs.ts:553-590`）走 `approval/request`，不经过本路径，保持 Reject / Allow once / Cancel / View full request details 不变。
4. 健壮性：在打开 overlay 前一次性校验当前 `approve` / `reject`（有 `remember` 时再加两个持久标签）都存在于 `question.options`；缺失时按现有行为抛错、不返回伪造标签。`Esc` / signal 中止继续拒绝回答并抛出 `ASK_ABORTED`。

**代码落点**：

- `src/ui/question-approval.ts:13-53`：重写 actions 构造为两态（普通/记住），维护闭包中的 `remembered`；不再引用 `intent.always`；把 toggle 能力传给审批选择组件并保留跨详情页状态。
- `src/ui/approval-choice.ts:15-77`：扩展可选的 remember 行/回调参数，在组件渲染中绘制复选框，在 `handleInput` 中拦截 `r` / 空格切换并调用 `tui.requestRender()`；其他调用方不传参数时行为不变。摘要区域预算继续给操作行与详情入口留空间，窄屏按现有 `truncateToWidth` 规则裁剪。
- `src/ui/dialogs.ts:833-836`：保持传入完整 question 与 `showApprovalChoice`；若实现选择独立组件，只在这里接线，不改动普通问答回答路径。
- `tests/question-approval.spec.ts:7-12,98-104`：把 fixture 改为 `remember`；更新“没有 always 动作”的断言；新增切换内存、普通/持久标签返回、作用域文案、详情返回保留勾选、缺失声明选项 fail closed、取消与窄屏宽度测试。
- 探针：保留 `scripts/fake-tty-approval.mjs:179-184` 的普通审批四种模式；另用/扩展 `scripts/fake-tty-question.mjs` 的真实 Host fixture 构造带 `remember` 的 `userQuestions.ask` 权限问题，实测未勾选允许、勾选允许、勾选拒绝、切换后取消四条路径，并断言 Host 收到的答案标签是 `remember.*` 或普通标签。

### 2. `chat` 预设、顺序对齐与预设可切换语义

**`chat` 预设**：从发布版 core `packages/bundle/web-app/presets/chat.patch.yml` 原样复制为 `presets/chat.patch.yml`：`id: chat`、`order: 2`、persona `complete: true / includeRuntimeContext: false`、`latest-reminder`、`tool-web`（fetch + searchTimeoutMs 60000）、`compaction-basic` + `command-compact`；不提供文件、shell 或委派工具，保留默认 preset 仍为 `ptc`（`cordis.patch.yml:35`）。把 `presets/ptc.patch.yml:9`、`minimal.patch.yml:9`、`cordis.patch.yml:9` 的 order 改为 3/4/5，与发布版 Web/SDK 预设一致；在 `package.json:14-20` 的 `dsh.bundle.patch` 中加入 `./presets/chat.patch.yml`。

`latest-reminder` 在 chat 预设的每轮用户输入后追加 `source.kind = 'latest-reminder'`、`form = 'snapshot'` 的用户上下文消息；现有 `contextShape()`（`src/ui/transcript.ts:207-230`）已经能按表单渲染为 `◇ context · latest-reminder`，无需新增渲染分支，但必须补测试覆盖这一来源，避免误当用户气泡或丢失。无需把 `@deepseek-ai/dsh-latest-reminder` 加入插件依赖：它由 Host CLI 包提供，遵循现有预设行只按名字引用 Host 包的惯例；以干净 profile 的 `upgrade-core-e2e.mjs` 验证解析，若真实消费 profile 找不到再评估显式依赖。

**`/preset` 语义**：

- 发布版 Host 的行为是：日志未记录 preset 的会话（例如导入或旧 profile 写入）无论已有多少轮次都可再次选择，首次以某个 preset 进入 running 时 Host 在 `turn/start` 前自动追加 `agent-preset/selected`；已记录 preset 且在其下开始过轮次后以 `agent-preset/locked` 拒绝。TUI 的 `presetCommand` 本来就只调用 `agentPresets.select()` 并捕获异常（`src/ui/commands/workspace-files.ts:41-50`），所以功能上会自动跟随。
- 需要更新的用户可见语义：把 `workspace-files.ts:73` 的选择器提示从 “Enter applies to a blank current session; started sessions use next /new” 改为说明“当前会话仍可切换时生效，否则设为下次 /new 默认值”；失败提示保留并明确“已更新下次默认值”。选项列表可读取 `sessionProjections.getProjections(session, ['agentPresetSelectable'])`（新增的 wire 投影，见 `agent-preset-registry/src/types.ts`）在标题或描述标注当前会话是否可切换；投影缺失或报错时退回仅依赖 `select()` 的 Host 拒绝，不自行推导“已启动”条件。
- 保留 `remember(id)` 在 `select()` 之前更新本地默认的行为（`workspace-files.ts:43-46`）：即使当前会话锁定，下一次 `/new` 仍使用新选择，并继续把 `selectedDefault` 写入 `agent-preset-registry` settings。
- 测试与探针：`tests/compaction.spec.ts:4` 的预设列表加入 `chat`（它挂载 compaction，但不挂载 tool-result pruner）；新增/调整单测覆盖 `/preset` 提示与投影不可用回退；`scripts/fake-tty-preset-locked.mjs` 仍应验证已记录 preset 的会话在轮次后锁定；新增或复用探针验证无 preset 记录的会话在已有轮次后仍可切换并在下一轮前记录选择。
- `scripts/upgrade-core-e2e.mjs:236` 的五套预设循环加入 `chat`：`chat` 与 `minimal` 一样没有工具往返（第 55、89、130、147、162 行的工具分支按 `preset === 'minimal' || preset === 'chat'` 处理），并断言发给 mock 模型的请求含 `latest-reminder` 的日期/语言行、且不含文件与 shell 工具。

### 3. 投影 API 迁移与出错语义

发布版 rc.2 的 `SessionProjectionRegistry` 新增 `getProjections(subject, keys?)`，`snapshot()` / `snapshotData()` 标记 `@deprecated` 但仍委托给新方法；快照对象新增 `meta`（每键的 `seq` / `stateVersion` / `registered` / `error`）与可选的 `error`（第一个失败的 client-visible 单元抛出的值）。某个单元的 `apply` 抛错后停在该 Session 已接受的前缀，不再拖垮其他键。

- 修改 `src/ui/commands/services.ts:232-235` 的 `SessionProjectionsService`、`src/runtime/agent.ts:61-64` 的 `ContextPressureReader`：以 `getProjections(session, keys?)` 替代 `snapshot`，返回类型补充可选 `meta` 与 `error`。
- 替换 4 处调用：`src/runtime/agent.ts:88,163`、`src/runtime/context-reading.ts:93`、`src/ui/app.ts:312`。读取后用共享小工具按 `meta[key]?.error === true` 丢弃失败键的值，让上下文区显示 `Context —` / 未知 stats / 无 todo，而不是把停止前缀当作当前状态；错误值只进 debug 日志，不打断状态行重绘。
- `src/ui/session-events.ts:67-74` 的 `onEventChanged` 监听签名不变，但上游现在会在单元首次比较时也发出通知；现有按 key 查找的写法无需改，回归 todo 与状态刷新即可。
- 测试：把 `tests/projection-status.spec.ts:10` 及任何 stub 中的 `snapshot` 改为 `getProjections`；新增一个投影单元 `meta.*.error = true` 时状态栏/上下文不显示陈旧值的单测，以及 todo 投影失败时不崩溃的回归。
- `session.snapshotEvents()` / `eventAt()` 在 rc.2 仍保留，不因 deprecation 编译失败；本轮不改动 transcript/metrics/export 的同步事件读取，也不新增调用。后续若要清理，应优先把派生数据迁到投影、把日志读取迁到 `readEvents()`，而不是在本次升级里做全量重构。

### 4. base 组合与上下文变化（验证项）

- base 新增 `working-directory-context` 行；`cordis.patch.yml` 不应禁用该行，否则模型将缺少必需的 `Current working directory: "<path>".` 运行时上下文。验收时用 `dsh --profile tui --dump-config` 断言该行存在，且旧 `working-directory` 行仍保留、`workingDirectoryEnvironment` 无任何源码引用。
- `latest-reminder` 与 `chat` 预设配套验证；`agent-instructions` 的本地 `.local.md` / 全局指令根行为由 Host 负责，TUI 不复制实现。
- `workspace-root/change` 旧日志可能仍有 `environment` 字段；rc.2 读取方忽略它并按本地主机处理，TUI 的 deliverables/export 只读 `cwd`（`src/runtime/deliverables.ts:99`），无需字段兼容代码。
- `SessionOrigin: rewind`：`src/runtime/session-list.ts:65` 的 `ownStoredSessions` 已按 `origin !== 'subagent'` 与 ID 前缀过滤；补一条 `origin: 'rewind'` 的头部分类单测或确认现有筛选测试覆盖，文档注明旧 alpha.4 核心会拒绝该 v4 头部。

## 实施步骤

执行顺序：步骤 1 与步骤 2 必须同批落地（否则类型检查/加载失败），步骤 3、4 可在依赖对齐后并行，步骤 5 统一验收。

### 步骤 1 · 依赖、版本与锁文件对齐

1. `package.json:3` 插件版本改为 `0.3.0-rc.2`；`dependencies`（第 57-65 行的 8 个包）、`peerDependencies`（第 68-78 行）、`devDependencies`（第 80-95 行对应的包）全部改为 `0.3.0-rc.2`；`@deepseek-ai/schemastery` 从 `3.20.0-alpha.3` 改为 `3.20.0`；dev `@deepseek-ai/cordis` 改为 `4.2.0`，peer 范围改为 `~4.2.0`。`@earendil-works/pi-tui` 保持 `1.5.2`（非本次范围）。
2. `pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude`：把 91 条中的 `@deepseek-ai/dsh-*@0.2.3-alpha.4` 全部替换为 `@0.3.0-rc.2`，删除已删除包的 `@deepseek-ai/dsh-fs-env@0.2.3-alpha.4`（第 35 行），把 Cordis 家族改为 `@deepseek-ai/cordis@4.2.0`、`@deepseek-ai/cosmokit@1.10.0`、`@deepseek-ai/cordis-plugin-group/include/loader@1.2.0`、`@deepseek-ai/cordis-plugin-timer@1.3.0`、`@deepseek-ai/schemastery@3.20.0`。`pnpm-lock.yaml` 由 `pnpm install` 生成，不手改；若新预发布包被最小发布年龄阻塞，临时用 `PNPM_CONFIG_MINIMUM_RELEASE_AGE=0` 安装并在 `minimumReleaseAgeExclude` 补齐 lock 中出现的所有 `@deepseek-ai/*` 新条目。
3. 核对：`pnpm why @deepseek-ai/cordis` 与 `pnpm why @deepseek-ai/schemastery` 只解析到目标版本；`pnpm-lock.yaml` 不再含 `0.2.3-alpha.4`、`4.2.0-alpha.3`、`3.20.0-alpha.3`；干净环境 `pnpm install --frozen-lockfile` 通过。Node 的 `engines` 不变。

### 步骤 2 · 迁移审批 `remember`

按“功能迁移 1”修改 `src/ui/question-approval.ts`、`src/ui/approval-choice.ts`（必要时 `src/ui/dialogs.ts` 接线）、`tests/question-approval.spec.ts`，并补真实 Host 探针。先在旧 typecheck 报错处确认所有 `intent.always` 引用清除，再验证普通 `showApproval()` 不受影响。

### 步骤 3 · 迁移 `chat` 预设与预设选择语义

新增 `presets/chat.patch.yml`，调整三套预设 order，更新 `package.json` 的 `dsh.bundle.patch` 列表和 README 预设说明；更新 `src/ui/commands/workspace-files.ts` 的 `/preset` 提示与可选 `agentPresetSelectable` 读取；更新 `tests/compaction.spec.ts`、`scripts/upgrade-core-e2e.mjs` 的预设循环和成功断言；补 `latest-reminder` transcript 单测。

### 步骤 4 · 迁移投影读取

按“功能迁移 3”修改投影接口与 4 处调用、错误键过滤和测试桩；确认 `grep -rn "projections.*snapshot\|\.snapshot(" src` 不再命中 Host 投影 API（仅测试局部变量名除外）。

### 步骤 5 · 文档与验收

- `README.md`：顶部版本链接补本设计；第 21 行 `dsh` 版本改为 `0.3.0-rc.2`；第 80 行预设列表补 `chat`；补充 `/preset` 新语义、审批记住开关交互；第 700-713 行兼容性矩阵更新为 DSH `0.3.0-rc.2`、Cordis `4.2.0`、Schemastery `3.20.0`，并写入 exec-host 改名、`working-directory-context`、`rewind` origin、pi-ai 目录变化（含 master-only 1.10 口径）与旧核心回退限制。
- `AGENTS.md` / `docs/progress-dsh-native-tui.md` 在本轮实际检查通过后更新测试基线、探针输出与证据目录；不要在实施前预填“通过”。

## 验证与放行

1. **本地门禁**：干净环境 `pnpm install --frozen-lockfile`；`pnpm check`（typecheck + tests + build）；所有 `src/` 文件不超过 1,000 行；若新增文件或修改调用导致相关测试更新，实跑并报告准确文件数/用例数。
2. **版本与配置**：`pnpm-lock.yaml` 无 alpha.4 依赖；`pnpm-workspace.yaml` 与 lock 同步且无 `dsh-fs-env`；`--dump-config` 断言 `working-directory-context` 行存在、五套预设行 `preset-standard/chat/ptc/minimal/cordis` 存在且 order 为 1..5、`workspace-changes.timeoutMs: 30000` 保留、无删除包/旧 `tool-cordis/host` 行。
3. **真实 Host 安装**：`node scripts/registry-install-smoke.mjs` 使用 `0.3.0-rc.2` 从官方 registry 安装成功并校验 CLI 版本；`DSH_EXPECTED_CORE=0.3.0-rc.2 node scripts/upgrade-core-e2e.mjs`（先按 README 生成 `.tgz` 并设 `DSH_CLI_ENTRY` / `DSH_TUI_TGZ`）在 standard / chat / ptc / minimal / cordis 五套独立 `DSH_HOME` 下通过；chat 验证 latest-reminder 与无文件/shell 工具，standard/ptc/cordis 验证工具往返、reload 与同版本恢复，minimal 验证无工具间歇路径。
4. **交互探针**：审批 remember 的未勾选/勾选/切换取消路径真实 Host 输出 PASS；`fake-tty-approval.mjs` 普通审批 PASS；`fake-tty-preset-locked.mjs`（已记录 preset 的锁定路径）与新增无记录 preset 切换路径 PASS；`fake-tty-question.mjs` / 普通问答与 `fake-tty-context.mjs` 不回归；`latest-reminder` transcript 单元覆盖。
5. **未发布 master 前向检查**：在单独分支或后续预发布发布后，复核 pi-ai 1.10.0 目录移除、2000px 图片默认上限与 `agents.register` 移除对本仓库测试/探针的影响；本轮不把 master-only 变更写成已发布验收条件。

## 风险与回滚

- **版本口径混用**：master-only 的 pi-ai 1.10 / 2000px / `dsh-agent-loop-testkit` 尚未发布到 npm 的 `0.3.0-rc.2`；把本地 core 源码结论当成已发布包会造成误判。实施以 npm 安装结果为准，并在升级记录中写明 tag 与本地 HEAD 的差异。
- **审批持久授权判断错误**：复选框只切换作用域，不能在没有 Enter 时提交；默认必须保持拒绝行选中；四个标签都要校验存在，确保 CUA 的 `Always allow / Always deny` 不被普通选项误替代。缺声明选项时 fail closed，不得回退到第一个选项。
- **投影出错语义**：停止单元的返回值是已接受前缀，不是当前完整状态；TUI 若直接显示会把陈旧上下文/统计当真。必须按 `meta.*.error` 过滤并退化显示，不能吞掉其他正常投影键。
- **预设顺序与解析**：`chat` 预设依赖 `latest-reminder`，若某个隔离 profile 的 CLI 依赖闭包没有解析到该包会加载失败；以 registry-install-smoke 与五预设 e2e 为准，失败时再加显式依赖并锁版本。order 修改会影响按 order 排序的预设选择器，需断言 1..5。
- **会话格式与回退**：格式版本仍为 V4，但 `origin: rewind` 头部会被 alpha.4 的 V4 校验拒绝；升级前备份 `$DSH_HOME`。回退时依赖、lock、profile 同批回滚并使用升级前的数据副本，不能只降插件。
- **旧日志/旧 profile**：带 `workspace-root/change.environment` 的旧日志仍可读，但只按本地主机工作目录处理；含 `agent-loop.agents:` 的自定义 profile 会收到警告且不再自动启动 Agent，需改用客户端/插件创建 Agent。
- **pi-ai 目录变化**：已保存的显式 `models` / `modelOverrides` 可能引用 1.9（及未来 1.10）移除的 ID，Host 会报告 missing-catalog；TUI 不自动替换模型，只依赖现有 `isModelInCatalog` 警告与目录展示，需在升级说明中提示用户检查。
- **未覆盖验证**：不把 Web/Desktop 的 `cua` 应用权限流程在无 CUA 权限 fixture 的情况下声称端到端通过；普通审批与 remember 问答路径分开验证。

## 非目标与未决议题

- 不移植 Web/Desktop/experimental 的 DeepSeek 聊天记录导入、sidechat、device-hub/device-info、app-cast/frame-forwarding/CUA 动画、远端连接、exec-host 远程主机切换与自动电脑操作面板；TUI profile 只挂载 `@deepseek-ai/dsh-base + dsh-native-tui`。
- 不实现 DeepSeek 官方账号登录：`src/ui/commands/login.ts` 的 `deepseek` 分支仍是占位；新账号请求头与 chat-history 导出接口只作为未来 `/login` / 导入功能的输入，不在本轮改动。
- 不全面迁移 `Session.snapshotEvents()` / `eventAt()` 同步读取，也不升级 `@earendil-works/pi-tui`（保持 1.5.2）；后续是否把导出/transcript 搬到异步 `readEvents()` 另立技术债任务。
- 若产品决定 TUI 不暴露通用聊天预设，可删除步骤 3 的 `chat` 预设部分，但 `/preset` 语义提示与 `latest-reminder` 渲染回归仍应保留；本设计建议按 Web/SDK 预设集合对齐，默认 preset 仍为 `ptc`。
- 后续预发布（包含 master-only 的 pi-ai 1.10、2000px 图片上限与测试注册迁移）发布后，再单独复核并更新兼容性矩阵。

## 参考

- [上游 tag 对比：dsh-v0.2.3-alpha.4...dsh-v0.3.0-rc.2](https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.2.3-alpha.4...dsh-v0.3.0-rc.2)
- [上游 0.3.0-alpha.1 指南：client-ui-rewind-removed](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/docs/upgrade-guide/v0.3.0-alpha.1/client-ui-rewind-removed/guide.zh.md)
- [上游 0.3.0-rc.1 指南：cua-bundle-retired](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/docs/upgrade-guide/v0.3.0-rc.1/cua-bundle-retired/guide.zh.md)
- [上游 0.3.0-rc.2 指南：cua-native-cleanup](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/docs/upgrade-guide/v0.3.0-rc.2/cua-native-cleanup/guide.zh.md)
- [上游 pi-ai 1.9.0 目录说明（发布 tag 补录）](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/docs/upgrade-guide/v0.2.3-alpha.4/pi-ai-1-9-model-catalog/guide.zh.md)
- 本地插件文件：`src/ui/question-approval.ts`、`src/ui/approval-choice.ts`、`src/ui/commands/workspace-files.ts`、`src/runtime/agent.ts`、`src/runtime/context-reading.ts`、`src/ui/app.ts`、`presets/*.patch.yml`、`pnpm-workspace.yaml`

## 实施记录（2026-12-14）

- 已按本设计完成依赖/锁文件、审批 `remember`、`chat` 预设与预设选择语义、投影 `getProjections()` 迁移，以及 README/progress 更新。
- 实施中发现并修正一项真实 Host 问题：base 组合自带 `agent-preset-registry` 禁用行，`cordis.patch.yml` 原先再插入同名行；`settings.update` 对 `agent-preset-registry` 校验时因重复行拒绝保存 `selectedDefault`。现改为在 `cordis.patch.yml` 顶层覆盖该禁用行（`disabled: false`、`config.default: ptc`），真实 Host 的 `/preset` 保存路径已恢复。
- 验证实跑：`pnpm install --frozen-lockfile`、`pnpm check`（148 文件 / 2,209 测试）、`registry-install-smoke.mjs`、`upgrade-core-e2e.mjs`（五套 preset）、`fake-tty-question.mjs`（普通问答 + remember 四路径）、`fake-tty-preset-locked.mjs`（无记录切换/记录选择/回合后锁定）、`fake-tty-context.mjs` 六组、`fake-tty-approval.mjs` 四组与 `--dump-config` 断言全部通过。证据见 [实施进度](progress-dsh-native-tui.md#2026-12-14--升级-dsh-030-rc2-与功能迁移)。

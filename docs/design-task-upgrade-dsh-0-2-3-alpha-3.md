# DSH 0.2.3-alpha.3 核心升级与移植方案

> 2026-11-29 制定并实施。升级前 TUI 基线为 `main`（`d955a9e`），运行核心为 `0.2.3-alpha.2`。
> 升级目标为 `0.2.3-alpha.3`。 [上游版本对比](https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.2.3-alpha.2...dsh-v0.2.3-alpha.3)

## 结论

- 本轮升级的主要收益是**核心稳定性修复**，不是终端新增能力：alpha.3 的 1,150 个提交里 Web / Desktop / Client / IM / CUA 占绝大多数，落到本仓库的只有少量行为变化和两处硬破坏。
- 硬破坏只有三处，全部在 Loader 行声明与依赖版本上：`@deepseek-ai/dsh-tool-executor-ptc` 包被删除并改名、`@deepseek-ai/dsh-tool-cordis/host` 入口被移除、全部 `@deepseek-ai/dsh-*` 与 Cordis/Schemastery 需同步到 alpha.3 配套版本。**不改则 profile 无法加载。**
- 两处默认值变化需要显式决策而非跟随：`tool-fs.applyPatch` 改为跟随 `edit`，`workspace-changes.timeoutMs` 由 30000 降为 3000。前者本仓库四套预设都写了显式 `false`，后者本仓库未写 config，会在大型仓库里静默失去改动卡片。
- 可移植能力按性价比排序，只把 `/mcp` 行声明展示、失败码文案、Subagent 默认模型入口列入本轮；插件引用 `@plugin`、`/model` 目录预校验、侧边会话 `/side` 单独立项。

## 事实基线（2026-11-29 核验）

| 事实 | 结果 |
| --- | --- |
| 目标版本 | npm `alpha` tag 上的 `@deepseek-ai/dsh` 与 `dsh-agent` 等均为 `0.2.3-alpha.3`（发布 2026-11-28T12:09Z）；本地 `deepseek-harness` master 已在该 tag，提交日期 2026-11-28 19:40 +0800 |
| 变更规模 | `dsh-v0.2.3-alpha.2..dsh-v0.2.3-alpha.3` 共 1,150 个提交（132 `feat`、322 `fix`），6,033 个文件，+249,458 / −32,204 |
| 删除的包 | `dsh-tool-executor-native`、`dsh-tool-executor-ptc`、`dsh-tool-office` |
| 新增的包 | 34 个。只有 `dsh-tool-registry-native` / `dsh-tool-registry-ptc`（`tool-executor-*` 的改名）会被本仓库预设按行名引用；其余 `dsh-tool-document`、`dsh-environment*`、`dsh-im*`、`dsh-read-aloud*`、`dsh-frame-forwarding`、`dsh-client-ui-*` 均属 Web/Desktop 面，本仓库不引用 |
| 本仓库引用的包 | `src/`、`presets/`、`cordis.patch.yml`、`package.json` 共出现 71 个 `@deepseek-ai/*` 名字，逐个对照 alpha.3 源码树后只有 `@deepseek-ai/dsh-tool-executor-ptc` 缺失 |
| Cordis 与 vendor | Cordis `4.2.0-alpha.2`，Schemastery `3.20.0-alpha.2`，cosmokit `1.10.0-alpha.2`，group / include / loader `1.2.0-alpha.2`，timer `1.3.0-alpha.2`（`d26338f6622`） |
| Node | `^24.22.3 \|\| >=26.13.1`，与现仓库一致，CI 与 release 的 `24.22.3` 无需改动 |
| `tool-cordis/host` | alpha.3 的 `@deepseek-ai/dsh-tool-cordis` `exports` 只剩 `.`、`./package.json`、`./locale/*.json`；核心 base / web-app 组合已无该行 |
| `tool-fs.applyPatch` | alpha.3 的 schema 为 `z.boolean()`（无默认），`resolveConfig` 取 `config.applyPatch ?? config.edit`（`packages/fs/tool-fs/src/index.ts:53,66-68`）；核心 standard / ptc 预设不再写该键 |
| `workspace-changes.timeoutMs` | 默认值 `30_000` → `3_000`（`packages/deliverables/workspace-changes/src/index.ts:53`） |
| `INVALID_TOOL_ARGUMENTS` | 新增失败码，`retryChoice: true`，并加入 `DEFAULT_RETRYABLE_CODES`（`packages/llm/llm/src/error.ts:47-50`、`retry-policy.ts:18-25`） |
| 会话 origin | `SessionOrigin = 'subagent' \| 'side'`（`packages/core/session/src/types.ts:143-144`）；V4 编解码器让 `side` 绕过冻结的 V2 头部编解码器 |
| SQLite 存储 | 事件行化 + 派生表，`frameEvents` 移除，旧库首次打开即升级且**早期版本无法再打开**；新增 `coldAfterDays`（默认 30）冷归档与 `.segments/sessions.sqlite.cold/*.jsonl.zst` |
| 本仓库存储 | `cordis.patch.yml` 与四套预设都没有 persistence 行，内置 profile 继续使用 JSONL，SQLite 变更不直接影响；风险只在共享 store 场景 |
| `plugin-manager` | `listBundles(names?)` 可选过滤，无参调用保持兼容；新增 14 个插件引用导出；`updateBundle` 签名不变但审批改为先落审批再删旧版本 |
| `mcp-manager` | `servers` 字典仍受支持；新增 `@deepseek-ai/dsh-mcp-manager/server` 行，该行 schema 拒绝 `enabled`；`static inject = ['tools']` 与 alpha.2 相同 |
| `mcp-client` | Streamable HTTP 会话失效后延迟关闭 + 重连后重发；与本仓库 `src/runtime/mcp-recovery.ts` 的观察目标互补 |
| `schedule` | 新增 `TimeSource`、`SourceError`、`SourceErrorCode`、`AutomationCandidate` 导出，无删除项 |
| 当前测试基线 | 132 个测试文件 / 1,902 项测试（`AGENTS.md`）；`pnpm-lock.yaml` 中 `0.2.3-alpha.2` 引用 756 处，`pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude` 87 条（其中 79 条为 alpha.2） |

## 目标与非目标

### 本轮目标

1. 依赖、lockfile、`minimumReleaseAgeExclude` 与 Cordis / Schemastery 配套版本对齐到 alpha.3。
2. 迁移两处 Loader 行与包名，使四套预设在新核心下可加载。
3. 对两处默认值变化做出显式决策，并把理由写进配置注释与 README。
4. 补齐 alpha.3 语义带来的展示与过滤差异，完成 `pnpm check` 与真实 Host 探针验收。

### 非目标

- 不引入 SQLite 持久化、不引入 Client/IM/CUA/环境类新包。
- 不在本次升级 PR 内实现侧边会话、插件引用 `@` 菜单等大改动（见步骤 6 的排期）。
- 不改动 CI / release 的 Node 版本，不改动 `engines`。
- 不 commit、不 push、不打 tag；发布与打包需用户另行确认。

## 实施步骤

执行顺序：步骤 1 与步骤 2 必须同一批次完成（否则 profile 无法启动），随后步骤 3、4 可并行，步骤 5 验收，步骤 6、7 收尾。

### 步骤 1 · 依赖与 lockfile 对齐

- `package.json`：TUI 自身版本与全部 `@deepseek-ai/dsh-*`（`dependencies` 15 个、`peerDependencies` 10 个、`devDependencies` 10 个）对齐到 `0.2.3-alpha.3`。
- `@deepseek-ai/schemastery` → `3.20.0-alpha.2`；`@deepseek-ai/cordis` 的 `devDependencies` → `4.2.0-alpha.2`，peer 范围由 `~4.2.0-alpha.1` 抬到 `~4.2.0-alpha.2`。
- `pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude`：79 条 `0.2.3-alpha.2` 改为 `0.2.3-alpha.3`；`@deepseek-ai/cordis` → `4.2.0-alpha.2`、`@deepseek-ai/cosmokit` → `1.10.0-alpha.2`、`cordis-plugin-group` / `-include` / `-loader` → `1.2.0-alpha.2`、`cordis-plugin-timer` → `1.3.0-alpha.2`、`@deepseek-ai/schemastery` → `3.20.0-alpha.2`。`@earendil-works/pi-tui@1.5.2` 不动。
- `pnpm-lock.yaml` 由 `pnpm install` 生成，不手改。解析新预发布依赖时可临时设 `PNPM_CONFIG_MINIMUM_RELEASE_AGE=0`。
- 不新增任何包：`dsh-tool-registry-ptc` / `-native` 只在预设里按行名引用，由 Host 组合提供，本仓库不必声明依赖（已核验当前 lock 不含 `dsh-tool-fs` / `dsh-tool-*` 同类条目）。

核对：`pnpm why @deepseek-ai/cordis` 与 `pnpm why @deepseek-ai/schemastery` 各自只解析一个目标版本；`grep -c "0.2.3-alpha.2" pnpm-lock.yaml` 为 0。

### 步骤 2 · Loader 行与包名迁移

1. `cordis.patch.yml:32-33` 删除 `cordis-inspect-providers` 行（`@deepseek-ai/dsh-tool-cordis/host`）。Host 检查提供方已由同文件 `:29-30` 的 `cordis-host-runner` 直接注册，删除即完成迁移，**不需要补行**。
2. `presets/ptc.patch.yml:126-127` 改为：

   ```yaml
   - id: tool-registry-ptc
     name: '@deepseek-ai/dsh-tool-registry-ptc'
   ```

   行 id 与包名都必须改：核心 base 组合的禁用行与 web-app 的 ptc 预设都是 `tool-registry-ptc`，保持 id 一致才能让 `cordis.patch.yml` 的按 id 覆盖继续生效。
3. 全仓复查残留：`grep -rn "tool-executor\|tool-cordis/host\|tool-office\|office_render" src presets cordis.patch.yml` 应为空。
4. `presets/*.patch.yml` 与 `cordis.patch.yml` 中其余 `@deepseek-ai/dsh-*` 行名（`dsh-mcp-manager`、`dsh-workspace-changes`、`dsh-host-webserver`、`dsh-schedule`、`dsh-tool-subagent/model-selection-settings` 等）在 alpha.3 全部存在，`mcp-manager` 的 `inject: [credentials]` 与 `servers: {}` 保持原样。

核对：`dsh --profile tui --dump-config` 中每个预设都出现 `tool-registry-ptc` 且没有行引用已删除的包。

### 步骤 3 · 默认值决策

两处都是"新核心改了默认，本仓库是否跟随"的产品决策，必须显式落定并在配置里体现。

1. **`apply_patch`**：本仓库四套预设显式写了 `applyPatch: !!js process.env.DSH_NATIVE_TUI_APPLY_PATCH === '1'`（`presets/ptc.patch.yml:30`、`standard:30`、`minimal:20`、`cordis:33`）。
   - 方案 A（跟随核心）：删除这四行的 `applyPatch` 与 `config` 包装，让 `applyPatch` 跟随 `edit`。模型会在 `edit` 旁看到 `apply_patch`，PTC 下作为 `run_code` 绑定出现；环境变量 `DSH_NATIVE_TUI_APPLY_PATCH` 随之失效。
   - 方案 B（保持现状）：保留显式 `false`，在注释与 README 写明"本仓库主动关闭 `apply_patch`，与核心默认相反"。
   - **已采用 A**（2026-11-29 决策）：standard / ptc / cordis 保留该键但改为 `!!js process.env.DSH_NATIVE_TUI_APPLY_PATCH !== '0'`，默认开启、`=0` 关闭；minimal 直接删除该键，跟随 `edit: false`，因此仍不提供 `apply_patch`，也不再接受环境变量打开。
2. **`workspace-changes.timeoutMs`**：`cordis.patch.yml:40-41` 未写 config，升级后单条 git 命令超 3 秒的轮次不再产生改动摘要，`/changes`、`/diff` 与改动卡片同时受影响；含大量未跟踪文件、冷缓存或慢文件系统的仓库最容易命中。
   - **已采用「显式钉住」**（2026-11-29 决策）：`workspace-changes` 行写 `config: {timeoutMs: 30000}`，并在注释与 README 说明代价。

### 步骤 4 · 语义对齐修复

- **失败码文案**：`src/ui/transcript.ts:307-313` 的 `turnFailureText` 已有 `CONTENT_REFUSED` 特判，同法补一条 `INVALID_TOOL_ARGUMENTS`：模型返回的工具参数不是合法 JSON 或不是对象时，核心会在工具执行前失败并重试新采样，终端应显示"模型返回了无效工具参数，已重试"而不是裸错误码。
- **会话 origin**：`src/runtime/session-list.ts:47-61` 的 `StoredSession.origin` 仍是 `string`，`ownStoredSessions` 只过滤 `subagent`。alpha.3 新增 `side` 后该过滤语义仍成立（侧边会话 id 不带 `native-tui-` 前缀），需要更新注释说明 `side` 也是"不属于本终端"的一类，避免下次误判。
- **plan 模式与弱沙箱请求**：核心现在把"等于或弱于当前模式"的 `sandbox_permissions` 当 no-op 接受，本仓库 `src/interaction-modes.ts:136-140` 只在严格更宽时放行，`planDenial`（`:306`）对任何 `sandbox_permissions` 直接拒绝。前者保持更严可接受但需在注释里写明这是有意的；后者不变（plan 模式本就不允许提权）。
- **MCP 行声明展示**：`src/ui/commands/mcp.ts:35-50` 只用 settings 字典里的 `transport` 装饰 `/mcp list`，通过 `@deepseek-ai/dsh-mcp-manager/server` 行注册的服务会显示 `unknown` 或 `(not configured)`。改为"字典优先，否则由 `view.configured` 标注为行声明"。
- **`/model` 预校验（可选）**：`packages/llm/llm/src/index.ts:733-744` 新增 `isModelInCatalog(provider, model)`，可在 `src/ui/commands/model.ts:24-49` 的 `selectModel` 里先判断目录成员，把错误提前到选型时。当前 `resolveModelInfo`（`model.ts:41`）报错已够用，此项可延后。

### 步骤 5 · 升级验证

1. `pnpm install` → `pnpm check`（类型检查、测试、构建）。基线为 132 文件 / 1,902 项测试，新基线以实际结果写入 `AGENTS.md`。
2. `node scripts/registry-install-smoke.mjs`（纯 registry 安装的 CLI 版本与 Loader 导出检查）。
3. `pnpm pack --pack-destination .tmp`，用 `scripts/upgrade-core-e2e.mjs` 在独立 `DSH_HOME` 安装实际 `.tgz`，覆盖 standard、ptc、minimal、cordis 四套预设的新建、模型路由、工具往返、reload、同版本恢复与正常退出。`upgrade-core-e2e.mjs` 与 `rc1-capabilities-e2e.mjs` 的版本断言默认读仓库 `package.json`，无需改动；可设 `DSH_EXPECTED_CORE=0.2.3-alpha.3` 显式断言。
4. 针对本次变更点补跑 fake-TTY 探针：`fake-tty-approval.mjs`（审批与沙箱）、`fake-tty-changes.mjs`（改动卡片与 `timeoutMs`）、`fake-tty-interaction-modes.mjs`（manual / accept-edits / plan）、`fake-tty-tool-details.mjs` 与 `fake-tty-edit-group.mjs`（`apply_patch` 展示）。
5. `/plugins update` 回归：用本地 tgz 走一次 `updateBundle`，确认审批先落盘再删旧版本、构建脚本被阻塞时仍能更新、失败时能装回原版本。

### 步骤 6 · 可移植功能（按性价比排序）

1. **`/mcp` 行声明展示**（已完成）：`src/ui/commands/mcp.ts` 新增 `describeTransport`，没有 settings 条目的已配置服务显示为 `plugin row` 并在列表尾部给出说明；`/mcp remove` 对这类服务改提示从 profile patch 删行。
2. **失败码文案**（已完成）：`src/ui/transcript.ts` 的 `turnFailureText` 识别 `INVALID_TOOL_ARGUMENTS`，输出“模型返回了无效工具参数；没有工具执行”。
3. **Subagent 默认模型入口**（无需代码）：`ctx.settings` 会投影 volatile Config 字段（核心 `docs/capability-seams.zh.md:803`），`defaultModel` 已能在 `/settings host` 编辑，不再新增命令。
4. **`/model` 目录提示**（已完成，改为非阻塞）：`selectModel` 成功后在 `isModelInCatalog` 报告目录外时给一条 warning，从不阻止用户指定的路由；Host 不提供该方法或目录读取失败时静默跳过。
5. **插件引用 `@plugin`**：alpha.3 导出 `parsePluginMentions`、`formatPluginMention`、`installPluginReference`、`renderPluginReferenceContext` 等 14 个符号，并新增 `plugin-reference` 消息 source。复用 `src/ui/autocomplete.ts:224` 的 `@` 管线再加一路候选即可，需要自建 `PluginReferenceReader`（`listBundles` / `readInventory` / `bundleDir` / `profile`）。工作量中等，收益是让模型理解被引用的插件包。
6. **侧边会话 `/side`**：`SessionOrigin` 新增 `side`，`session-controller` 的 fork 已支持 `origin: 'side'` 与 `parentSession` 记录。本仓库目前没有任何 fork 命令，需自行实现分叉、头部继承与列表区分。能力最大、成本也最大，建议单独立项，不进升级 PR。

**明确不移植**：`foldConsumedWorkForEvent`（本仓库 `session-events.ts` 有独立 `SessionEventCursor`）、`ToolDefinition.guidance`、PTC 新指令文案、SQLite 冷归档 UI、`dsh-environment*`、IM / 语音 / Office 相关包。

### 步骤 7 · 文档与记录

- `README.md`：版本行（`:11`、`:19`、`:602`、`:691`）改为 alpha.3 与 Cordis `4.2.0-alpha.2`；补充 `apply_patch` 决策、`workspace-changes` 超时语义、PTC 行改名说明。
- `AGENTS.md`：更新实测测试基线。
- `docs/progress-dsh-native-tui.md`：按日期追加本次升级的命令与结果。
- 本文件"实施记录"回填日期、命令、结果与证据目录。

## 验证与放行

### 本地检查

每个可编译批次后运行 `pnpm typecheck` 与相关模块测试；涉及终端行为的步骤运行对应 fake-TTY 探针。

### 放行门禁

1. 干净环境 `pnpm install --frozen-lockfile`、`pnpm check` 通过，无源文件超过 1,000 行。
2. `registry-install-smoke.mjs` 通过，CLI 从官方 registry 解析到 `0.2.3-alpha.3`。
3. `upgrade-core-e2e.mjs` 用本次 `.tgz` 在四套独立 `DSH_HOME` 下全部通过；断言加载的 TUI 包版本、Host 服务与预设实际激活。
4. 步骤 4 的每个改动点至少有一条针对性单测或探针证据。
5. alpha.2 会话副本可由 alpha.3 恢复并继续一轮（模型、历史、附件）。

### 终端体验

主屏与全屏分别核对：`/changes` 与 `/diff` 在大仓库下的表现、`/mcp list` 的行声明展示、`/model` 切换后的通知位置、plan / manual 模式下的沙箱提权行为。

## 风险与回滚

- **回退不可行**：alpha.3 写入的 SQLite store 无法被 alpha.2 打开（事件行化 + 头部 `side` 在 alpha.2 的严格 schema 下会抛 `SessionPersistenceCorruptionError`）。升级前备份 `$DSH_HOME` 的 profile 与会话数据，回退时使用数据副本，并与依赖、lockfile、配置按同一批次回滚。
- **行声明遗漏的影响范围不同**：`cordis.patch.yml:32-33` 的 `tool-cordis/host` 行不删会让**所有 profile** 加载失败；`presets/ptc.patch.yml:126-127` 的旧包名只让 ptc 预设失败。`--dump-config` 只能看到合成配置，必须用真实启动确认。
- **`workspace-changes` 超时降级**容易被误判为 TUI 回归：大仓库验收前先明确决策，避免把"没有改动卡片"当成 bug 追。
- **`apply_patch` 决策不一致**会让模型指令与工具集不匹配（提示词说能用、工具不存在，或反之）；方案 A 与 B 必须一次定到底。
- **`mcp-client` 重连语义变化**与 `src/runtime/mcp-recovery.ts` 的观察器叠加时，若核心已在重连，本仓库的失败计数应继续跳过（现有 `coreIsRecovering` / `mcpAuthorizationInProgress` 判断已覆盖），需在探针里确认不会重复重启。

## 未决议题

- ~~`apply_patch` 采用方案 A（跟随 `edit`）还是方案 B（显式关闭）~~ —— 2026-11-29 选定 A。
- ~~`workspace-changes.timeoutMs` 是否显式钉在 30000~~ —— 2026-11-29 选定显式钉住。
- 步骤 6 的 5（插件引用 `@plugin`）与 6（侧边会话 `/side`）尚未开始，建议单独立项。
- 上游 alpha.3 发布说明与 changelog 尚未逐条核对，若发现新的破坏性条目需回填本文件。

## 实施记录

2026-11-29 在 macOS arm64、Node `24.22.3`、pnpm `12.14.0` 执行；验证用 CLI 为 registry 安装的 `0.2.3-alpha.3`。

| 检查 | 结果与证据 |
| --- | --- |
| `pnpm install` | 依赖、`pnpm-workspace.yaml` 的 87 条 `minimumReleaseAgeExclude` 与锁文件对齐；`pnpm-lock.yaml` 中 `0.2.3-alpha.2` 与 `alpha.1` 引用均为 0。实装 `dsh-agent` / `dsh-llm` / `dsh-session` / `dsh-plugin-manager` / `dsh-mcp-manager` / `dsh-schedule` / `dsh-host-webserver` / `dsh-scope` 均为 `0.2.3-alpha.3`，Cordis `4.2.0-alpha.2`，Schemastery `3.20.0-alpha.2`。 |
| `pnpm check` | 类型检查、144 个测试文件的 2,123 项测试、构建全部通过（基线 2,112 项，新增 11 项）。 |
| `registry-install-smoke.mjs` | 纯 registry 安装的 `@deepseek-ai/dsh@0.2.3-alpha.3` 通过，CLI 与 `dsh-app-boot` 均解析到 `cordis-plugin-loader@1.2.0-alpha.2`。证据目录 `.tmp/registry-install-GsLetN`。 |
| `upgrade-core-e2e.mjs` | 实际 `.tgz` 在四套独立 `DSH_HOME` 下全部通过：standard / ptc / cordis 的新建、模型路由、工具往返（`read` 与 PTC `run_code`）、reload、同版本恢复；minimal 按预期间歇跳过工具往返。`PASS core=0.2.3-alpha.3 tui=0.2.3-alpha.3 packed=true`，证据 `/var/folders/.../upgrade-core-sZMJb2`。 |
| `rc1-capabilities-e2e.mjs` | `DSH_NATIVE_TUI_APPLY_PATCH=0` 时 `apply_patch` 不在工具集；`=1` 时 standard（原生）与 ptc（`run_code`）均完成 3 个操作的补丁并落盘；未读编辑拒绘、Schedule 管理通过。`PASS core=0.2.3-alpha.3`，证据 `.tmp/rc1-capabilities-HxtPTd`。 |
| `fake-tty-tool-details.mjs` | `RESULT PASS`，十项检查全为 true（MCP / todo / bash 预览、完整详情、审查无副作用、拒绝、技能与卡片摘要、允许写入生效）。 |
| `fake-tty-interaction-modes.mjs` | `RESULT PASS`，`task 19`、`reviews 3`、未超时；覆盖 manual / accept-edits / plan 与恢复后的权限状态。 |
| `--dump-config` | 合成配置中 `workspace-changes.timeoutMs: 30000`；`tool-registry-native` / `tool-registry-ptc` 行存在，无 `tool-executor-*`；无 `cordis-inspect-providers` 与 `tool-cordis/host`；`applyPatch` 表达式只出现在三套预设，minimal 已无该键。 |
| `fake-tty-changes.mjs` | 探针在新 `DSH_HOME` 上运行、正常退出，但该 home 没有含改动摘要的会话，输出为 `No workspace-change summary recorded for this session yet.`。30000 超时改由上面的 `--dump-config` 断言，改动卡片本身待有历史会话的 profile 复测。 |

尚未覆盖：真实模型下的 `/changes` 卡片、`/plugins update` 的本地升级往返、真实 MCP Streamable HTTP 会话失效重连、alpha.2 会话副本的跨版本恢复（本轮未建基线副本）。

## 参考

- [alpha.3 发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.3-alpha.3)
- [工具执行器改为根注册表](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.3/docs/upgrade-guide/v0.2.3-alpha.2/tool-registry-roots/guide.zh.md)
- [Host 检查提供方移入 `cordis-host-runner`](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.3/docs/upgrade-guide/v0.2.3-alpha.2/cordis-inspect-providers-host-runner/guide.zh.md)
- [`apply_patch` 默认跟随 `edit`](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.3/docs/upgrade-guide/v0.2.3-alpha.2/apply-patch-default-on/guide.zh.md)
- [工作区改动记录 3 秒后放弃 git 命令](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.3/docs/upgrade-guide/v0.2.3-alpha.2/workspace-changes-timeout/guide.zh.md)
- [侧边会话 `origin: "side"` 持久化变更](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.3/docs/persistence-changes/2026-11-20-side-session-origin.zh.md)
- [SQLite 存储说明（事件行、派生表、冷归档）](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.3/packages/session/session-persistence-sqlite/README.zh.md)
- [上一轮实施方案](design-task-upgrade-dsh-0-2-3-alpha-2.md)

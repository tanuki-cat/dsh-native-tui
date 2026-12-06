# DSH 0.2.3-alpha.4 核心升级与移植方案

> 2026-12-06 制定。升级前 TUI 基线为 `main`（`25eaf34`），运行核心为 `0.2.3-alpha.3`。
> 升级目标为 `0.2.3-alpha.4`。[上游版本对比](https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.2.3-alpha.3...dsh-v0.2.3-alpha.4)

## 结论

- alpha.4 对本仓库是**低破坏、低移植收益**的一次升级：核心变化集中在 Session 模块拆分、pi-ai 1.8.0、Cordis 事件语义与 Web/Desktop/IM/CUA，终端不需要跟随新 UI。
- 按当前源码静态核对，唯一的源码级破坏是 `tests/session-drafts.spec.ts` 里的 `Session.create`；`@deepseek-ai/dsh-session` 删除的 `./fork`、`./surface`、`./locale/*` 子路径本仓库未使用，行名与包名没有硬破坏。
- 升级主体是**依赖矩阵 + 一处测试迁移 + 文档**；可移植能力只有三项：`/workspaces archive-all`、PTC 程序调用标题/Verbose 子调用、`dsh-upgrade-plugin` 技能根。
- `session auto-resume`、session activity、remote environment、CUA 可读操作名不进入本次升级 PR，另行评估。

## 事实基线（2026-12-06 核验）

| 事实 | 结果 |
| --- | --- |
| 目标版本 | npm `alpha` 上的 `@deepseek-ai/dsh-*` 为 `0.2.3-alpha.4`；本地 tag `dsh-v0.2.3-alpha.4` 提交于 2026-12-05 20:54 +0800，Release 发布于 2026-12-05T14:16Z |
| 变更规模 | 737 个提交（109 个 first-parent PR、612 个非合并提交），4,005 个文件，+141,102 / −30,538 |
| 升级指南 | `docs/upgrade-guide/v0.2.3-alpha.3/` 共 24 条（session store/data、Session 构造、tool parent、Cordis emit/listener、models/desktopFiles Remote、pi-ai、CUA、directory picker 等） |
| 新增包 | `dsh-session-store`、`dsh-session-data`、`dsh-session-data-persisted`、`dsh-remote-config`、`dsh-session-auto-resume`、`dsh-tool-environment`、`dsh-environment*`、`dsh-fs-env`、IM 相关包；**无删除包** |
| 本仓库引用的包 | `src/`、`presets/`、`cordis.patch.yml` 共 50 个 `@deepseek-ai/*` 名字，逐个对照 alpha.4 源码树后全部存在 |
| Cordis 与 vendor | Cordis `4.2.0-alpha.3`，Schemastery `3.20.0-alpha.3`，cosmokit `1.10.0-alpha.3`，group / include / loader `1.2.0-alpha.3`，timer `1.3.0-alpha.3`，hmr `1.2.0-alpha.3`，http `1.6.1-alpha.3` |
| Node | `^24.22.3 || >=26.13.1`，与现仓库一致 |
| `session` 行 | base 行 id 仍为 `session`，name 改为 `@deepseek-ai/dsh-session-store`（`packages/bundle/base/cordis.patch.yml:40-41`）；新增 `session-data-persisted` 行（`:149-150`） |
| `dsh-session` 导出 | `.` 与 `./types` 保留；删除 `./fork`、`./surface`、`./locale/*` 子路径。`SessionId` 仍是值导出，`Session` / `SessionEvent` / `TurnEndReason` 仍是类型导出 |
| `Session.create` | alpha.4 删除 `Session.create` / `fromRestore` / `SessionStore.create/prepare/fork`；本仓库唯一调用点在 `tests/session-drafts.spec.ts:2,9-11` |
| `tool-call-parent` | `ToolExecutionInput.parent` 改为 `{ token, environment }`；本仓库不读该字段 |
| CUA | `blockSystemInput` 的默认值翻转为 `true`，作用于 `ui-cua` / `cua-macos` / `cua-windows` helper 组合；TUI 挂载的是 `cua-driver-native`（`Config` 为空）与 `computer-use` 注册表，不受该默认值影响 |
| 插件兼容技能 | 新增 `@deepseek-ai/dsh-agent-preset/skills/dsh-upgrade-plugin`；只有 `cordis` 预设通过 `customSkillDirs` 挂了该技能根（`presets/cordis.patch.yml:125-131`），`standard` / `ptc` 没有 |
| 当前测试基线 | 最近一次 progress 记录为 146 个测试文件 / 2,169 项测试；`AGENTS.md:32` 仍写 144 / 2,123，升级后按实跑更新 |
| 回滚面 | Session 格式仍是 V4（`SESSION_FORMAT_VERSION = 4`）；回退需要依赖、lockfile、profile 同批回滚，并先备份 `$DSH_HOME` |

## 目标与非目标

### 本轮目标

1. 依赖、lockfile、`minimumReleaseAgeExclude` 与 Cordis / Schemastery / vendor 版本对齐到 alpha.4。
2. 迁移 `Session.create` 测试，恢复 `pnpm check`。
3. 移植 `/workspaces archive-all`、`dsh-upgrade-plugin` 技能根、PTC 程序调用标题与 Verbose 子调用。
4. 更新 README、AGENTS 测试基线与 progress 记录，并跑完升级门禁。

### 非目标

- 不挂载 `session-auto-resume`、`environment` / `environment-ssh`，不实现 session activity 面板或 CUA 专用卡片。
- 不实现 `/side`、插件引用 `@plugin` 等 alpha.3 已排期的独立项。
- 不改 CI / release 的 Node 版本，不改 `engines`。
- 不 commit、不 push、不打 tag；发布与打包需用户另行确认。

## 实施步骤

执行顺序：步骤 1 与步骤 2 同一批次完成（否则 `pnpm check` 失败）；步骤 3 复核；步骤 4、5、6 可并行；步骤 7 收尾。

### 步骤 1 · 依赖与 lockfile 对齐

- `package.json`：TUI 自身 `version` 与全部 `@deepseek-ai/dsh-*`（`dependencies` 8 个、`peerDependencies` 9 个、`devDependencies` 10 个）改为 `0.2.3-alpha.4`。
- `@deepseek-ai/schemastery` → `3.20.0-alpha.3`；`@deepseek-ai/cordis` 的 `devDependencies` → `4.2.0-alpha.3`，peer 范围由 `~4.2.0-alpha.2` 抬到 `~4.2.0-alpha.3`。
- `pnpm-workspace.yaml`：79 条 `0.2.3-alpha.3` 改为 `0.2.3-alpha.4`；7 条 vendor `*.alpha.2` 改为 `*.alpha.3`（cordis、cosmokit、group、include、loader、timer、schemastery）。`@earendil-works/pi-tui@1.5.2` 不动。
- `pnpm-lock.yaml` 由 `pnpm install` 生成，不手改。解析新预发布依赖时可临时设 `PNPM_CONFIG_MINIMUM_RELEASE_AGE=0`。
- 不新增包：本次移植只用到已存在的 `@deepseek-ai/dsh-workspace` / `@deepseek-ai/dsh-agent-preset`，通过 Host 服务与技能根访问。

核对：`pnpm why @deepseek-ai/cordis` 与 `pnpm why @deepseek-ai/schemastery` 各自只解析一个目标版本；`grep -c "0.2.3-alpha.3" pnpm-lock.yaml` 为 0。

### 步骤 2 · 迁移 `Session.create` 测试

`tests/session-drafts.spec.ts` 只需要一个带 `id`、`header.cwd`、`header.agentPreset` 与 `snapshotEvents()` 的 Session 视图，不需要真实日志。把 value import 改为 type import，并构造结构化假对象：

```ts
import { SESSION_FORMAT_VERSION, SessionId } from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session'

const session = (id: string, cwd = '/work/a', preset = 'ptc'): Session => ({
  id: SessionId(id),
  header: {
    version: SESSION_FORMAT_VERSION,
    id: SessionId(id),
    createdAt: 0,
    cwd,
    isSeeded: false,
    agentPreset: preset,
  },
  snapshotEvents: () => [],
}) as unknown as Session
```

`SessionDrafts.save` 只读 `session.id`、`session.snapshotEvents()` 与 `session.header.agentPreset`（`src/runtime/agent.ts:53-59`），该假对象覆盖全部路径；测试里原有的 `as unknown as Session` 视图（`:85`）继续可用。

不使用 `Session.fromData`：它需要 `ctx.sessionData` 提供的可写数据，为一个纯 UI 单元测试引入真实数据层不划算。若未来测试需要真实 Session，再单独建 Host fixture。

核对：`pnpm vitest run tests/session-drafts.spec.ts` 通过；全仓 `grep -rn "Session.create" src tests scripts` 为空。

### 步骤 3 · 核心语义复核

1. **行与配置**：`dsh --profile tui --dump-config` 中 `session` 行的 name 为 `@deepseek-ai/dsh-session-store`，存在 `session-data-persisted`，没有旧的 `dsh-session` 插件行；四套预设的 `tool-registry-native` / `tool-registry-ptc`、`workspace-changes.timeoutMs: 30000` 保持不变。
2. **pi-ai 目录**：alpha.4 删除 310 个模型 ID、新增 362 个；TUI 的 `/model` 读 Host 实时目录，不写死列表。回归 `provider add` 的显式 `models`：若用户 profile 含被删除的 ID，确认 `/provider models` 能显示 missing-catalog 诊断，不静默吞掉。
3. **Off 档**：DeepSeek 账号/API 的目录不再列 Off；TUI 的 `/reasoning` 与 `Shift+Tab` 从 `resolveModelInfo().reasoning.efforts` 取档位（`src/ui/commands/model.ts:41-52`），应自动跟随。回归已保存 `off` 的旧会话，确认不会误报未知档。
4. **CUA**：TUI 的 `cua-driver-native` 不消费 `blockSystemInput`；不要为了“保持旧行为”给 `computer-use` 行加 helper 配置，也不要抄 `ui-cua` 的 settings。若未来挂 `cua-macos` / `cua-windows`，再显式决策。
5. **Cordis**：本仓库不调用 `ctx.emit/parallel/serial/bail/waterfall`，事件聚合与移除监听器语义由核心处理；只需确认 `ctx.on` 的监听器没有依赖“抛错会中断后续监听器”的旧行为。
6. **插件兼容**：`/plugins update` 已渲染 `incompatible`（`src/ui/commands/plugin-update.ts:32,46`），alpha.4 的兼容拒绝不需要新 UI；只需在失败提示里保留 `code` 与 `diagnostic`。

### 步骤 4 · 移植 `/workspaces archive-all`

Host 能力：`WorkspaceRegistry.archiveAllSessions(workspaceId)` 一次归档工作区全部未归档会话，返回被归档的 session id；任一成员活跃时抛 `WorkspaceActiveSessionsError`（`packages/workspace/workspace/src/index.ts:100-109`），错误带 `workspaceId` 与 `sessions: [{ sessionId, activity }]`，且**不写入任何归档**。

实现要点：

1. `src/ui/commands/services.ts:146-155` 的 `WorkspaceService` 增加可选方法：

   ```ts
   archiveAllSessions?(workspaceId: string): Promise<readonly string[]>
   ```

   设为可选，旧 Host 上命令给出明确 warning。同一接口补 `readonly archivedSessionIds: readonly string[]`：Host registry 已暴露该字段，`src/ui/commands/sessions.ts:33` 已有同样的 duck-type 用法，用于计算未归档候选数。
2. `src/ui/commands/workspace.ts` 增加 `archive-all [<workspace-id>]` 分支：
   - 无参数时用 `resolveByPath(sessionCwd(ctx))` 解析当前工作区；有参数时用 `get(id)`。
   - **安全门禁**：若 `workspace.sessionIds` 含 `ctx.active.id`，拒绝并提示先切到该工作区之外的会话；上游 API 没有排除项，直接归档当前会话会让它在后续列表/归档集中消失。
   - 用 `showChoice` 二次确认，文案说明“会归档该工作区全部未归档会话，包括其他前端创建的会话”。
   - 统计候选数（`sessionIds` 去掉 `archivedSessionIds`，后者由接口新增字段提供），确认后调用；成功 notice 显示归档数量与前几个 id。
   - 捕获 `name === 'WorkspaceActiveSessionsError'` 的错误，列出活跃 session id 与 activity；其他错误走 `errorMessage`。
3. 测试：`tests/commands.spec.ts` 用 `contextOf({ workspaceRegistry: ... })` 覆盖成功、活跃拒绝、服务缺失三条路径；`showChoice` 已被 mock，可直接断言确认文案。
4. 探针：`scripts/fake-tty-workspace-actions.mjs` 追加一次 `/workspaces archive-all`（在 `unarchive` 之后，或换一个隔离 `DSH_HOME`），确认不会归档当前会话、活跃拒绝提示可读。
5. 文档：README 命令表与 `/workspaces` 说明补 `archive-all`，并写明“包括其他前端的会话”。

### 步骤 5 · 暴露 `dsh-upgrade-plugin` 技能

`presets/cordis.patch.yml:125-131` 已把 `@deepseek-ai/dsh-agent-preset/skills` 加入 `customSkillDirs`，因此 `cordis` 预设能看到 `dsh-doc` 与 alpha.4 新增的 `dsh-upgrade-plugin`；`standard` 与 `ptc` 只有 `skill-filesystem` 的磁盘根。

给 `presets/standard.patch.yml:40-41`、`presets/ptc.patch.yml:40-41` 的 `skill-filesystem` 行补同一段配置：

```yaml
          - id: skill-filesystem
            name: '@deepseek-ai/dsh-skill-filesystem'
            config:
              customSkillDirs:
                - !!js process.getBuiltinModule('node:path').join(process.getBuiltinModule('node:path').dirname(process.getBuiltinModule('node:module').createRequire(baseUrl).resolve('@deepseek-ai/dsh-agent-preset/package.json')), 'skills')
```

`minimal` 没有 skill 行，保持现状。验收：`/skill list` 出现 `dsh-upgrade-plugin` 与 `dsh-doc`，`/skill read dsh-upgrade-plugin` 能读到正文；不改变现有磁盘技能的优先级。

### 步骤 6 · PTC 程序调用标题与 Verbose 子调用

上游 alpha.4 的语义：程序调用的折叠标题用子调用共享的活动命名，带 `×N` 计数；Verbose 直接展示代码与子调用列表。TUI 的 compact 卡片已列 `callLines`，但标题只有 `Ran code · <description>`，detailed 卡片只有代码、不列子调用。

实现要点：

1. 新增 `src/ui/tool-activity.ts`：复制 `packages/client/ui-tool/src/client/tool/models/sub-call-activity.ts` 的工具→活动映射（17 类，含 `subagent_*` 前缀），导出 `ToolActivity`、`toolActivity(name)` 与 `activityLabel(activity)`；TUI 不 import `@deepseek-ai/dsh-client-ui-tool`。
2. `src/ui/transcript.ts` 的 tool block 增加两个可选字段：

   ```ts
   readonly callActivity?: ToolActivity | 'mixed'
   readonly callCount?: number
   ```

   类型从 `tool-activity.ts` type-only 导入，避免循环依赖。
3. 重构 `rememberPtcCall`（`src/ui/transcript.ts:504-527`）：在 `PTC_CARD_TOOLS` 早退之前更新活动与计数，保证 `write` / `edit` / `apply_patch` 也计入；活动合并规则为“相同保留、未知或不同转 `mixed`”；`callLines` 的去重与 10 行预算保持不变。
4. `src/ui/code-execution-card.ts:120-175`：
   - 标题在 `callActivity` 非 `mixed` 时用 `executionVerb + activityLabel`，否则保留 `Ran code`；`callCount > 1` 时追加 `×N`；description 仍作为后缀。
   - detailed 分支在源码预览之后、结果之前渲染 `callLines`（dim）与 `+ N more calls`，与 compact 共用同一份数据。
5. 测试：新增 `tests/tool-activity.spec.ts`（映射、未知工具、`subagent_*`、mixed 合并）；`tests/transcript.spec.ts` 的 PTC dispatch 断言补 `callActivity` / `callCount`；`tests/tool-card.spec.ts` 或新增 card spec 断言标题、`×N`、detailed 子调用列表。
6. 探针：`scripts/fake-tty-tool-details.mjs` 的 PTC 组检查标题与折叠行；再跑一次 `fake-tty-changes.mjs`，确认卡片高度变化不影响改动卡片。

### 步骤 7 · 文档与记录

- `README.md`：头部版本链接补 alpha.4（`:11-12` 附近）、`dsh` 版本（`:20`）、`/workspaces` 命令表（`:247`）、打包示例（`:609`）、兼容性矩阵（`:698` 起）补本次变化。
- `AGENTS.md:32`：测试基线改为实跑结果。
- `docs/progress-dsh-native-tui.md`：按日期追加升级与移植的命令、结果与证据目录。
- 本文件“实施记录”回填日期、命令、结果与证据。

## 验证与放行

### 本地检查

每个可编译批次后运行 `pnpm typecheck` 与相关模块测试；涉及终端行为的步骤运行对应 fake-TTY 探针。

### 放行门禁

1. 干净环境 `pnpm install --frozen-lockfile`、`pnpm check` 通过，无源文件超过 1,000 行。
2. `node scripts/registry-install-smoke.mjs` 通过，CLI 从官方 registry 解析到 `0.2.3-alpha.4`。
3. `DSH_EXPECTED_CORE=0.2.3-alpha.4 node scripts/upgrade-core-e2e.mjs` 用本次 `.tgz` 在四套独立 `DSH_HOME` 下全部通过（standard / ptc / cordis 的工具往返与 reload，minimal 按预期间歇）。
4. 探针：`fake-tty-workspace-actions.mjs`（archive-all）、`fake-tty-tool-details.mjs`（PTC 标题与子调用）、`fake-tty-approval.mjs`、`fake-tty-changes.mjs`、`fake-tty-skill.mjs`（技能根）实际输出 `PASS`。
5. `--dump-config` 断言：`session` 行 name 为 session-store、`session-data-persisted` 存在、`workspace-changes.timeoutMs: 30000`、无旧 `tool-executor-*` / `tool-cordis/host`。
6. 真实终端：`/workspaces archive-all` 的确认、活跃拒绝与成功提示；`/skill list` 含 `dsh-upgrade-plugin`；PTC compact/detailed 卡片的标题、`×N`、子调用列表。

### 终端体验

主屏与全屏分别核对：`/workspaces archive-all` 在大量会话与含其他前端会话的工作区下的提示；PTC 卡片在 60/100/160 列下的标题截断与高度；`/skill list` 的分页与来源标签。

## 风险与回滚

- **`Session.create` 只影响测试**：`src` 不构造 Session；若其他测试或脚本有同类调用，`pnpm typecheck` 会立即暴露。不要为了通过测试而放宽类型或跳过用例。
- **`dsh-session` 子路径删除**：本仓库未使用，但第三方插件可能 import `./fork` / `./surface`；`/plugins` 若出现兼容拒绝，按 `dsh-upgrade-plugin` 技能排查，不要改核心包。
- **pi-ai 目录收缩**：用户 profile 的显式 `models` 可能含被删除的 ID；必须显示诊断，不能静默回退到默认模型。
- **archive-all 的会话范围**：它按工作区归档，包含 Web/其他前端的会话；确认文案必须写明。当前会话在该工作区时拒绝，避免归档正在使用的 Session。
- **PTC 卡片高度**：标题与 Verbose 子调用会改变 retained transcript 的行数；确认 `maxEntries` 与 main-screen/fullscreen 的重绘行为，必要时限制 detailed 列表行数。
- **技能根的目录体积**：`customSkillDirs` 只增加两个按需加载的技能，不改变模型上下文；若 `/skill list` 太长，先检查分页而不是移除根。
- **回退**：Session 格式仍为 V4，但 alpha.4 可能写入 alpha.3 不认识的事件或投影；不承诺跨版本直接读取。升级前备份 `$DSH_HOME`，回退时依赖、lockfile、profile 同批回滚，并使用升级前的数据副本。

## 未决议题

- `archive-all` 遇到当前会话时：拒绝（本方案）还是提供 `--force` 由用户确认后归档？建议先拒绝，观察真实使用后再加逃生口。
- `session auto-resume` 是否在 TUI 挂 Host 行：它会按 store 全局标记恢复所有普通 Session（含其他前端），且 Web 恢复卡片不可复用；建议单独立项。
- session activity 是否值得移植：上游是 client-only 服务，TUI 需自行从 `agents` / `jobs` / `subagents` 派生；单前台会话收益有限。
- CUA 可读操作名与截图展开：仅在外观层面，等终端用户实际使用 CUA 后再评估。

## 实施记录

2026-12-06 在 macOS arm64、Node `24.23.0`、pnpm `12.14.0` 执行；alpha.4 CLI 来自 registry 安装。

| 检查 | 结果与证据 |
| --- | --- |
| `pnpm install` | 依赖、`pnpm-workspace.yaml` 排除项与锁文件对齐；新增 `dsh-fs-env` / `dsh-session-data` / `dsh-session-store` / `dsh-util-file-operations` 四条 release-age 排除后，supply-chain 检查通过 |
| `pnpm check` | 类型检查、147 个测试文件的 2,185 项测试、构建全部通过 |
| `registry-install-smoke.mjs` | PASS：纯 registry 安装的 `@deepseek-ai/dsh@0.2.3-alpha.4`，CLI 与 `dsh-app-boot` 均解析到 `cordis-plugin-loader@1.2.0-alpha.3`；证据 `.tmp/registry-install-TKFvVX` |
| `upgrade-core-e2e.mjs` | PASS：standard / ptc / cordis 的模型路由、工具往返、reload 与同版本恢复，minimal 按预期间歇；`PASS core=0.2.3-alpha.4 tui=0.2.3-alpha.4 packed=true`，证据 `/var/folders/zp/qvnwq7f950lgt23nq1ch9r080000gn/T/upgrade-core-cErXXN` |
| `fake-tty-skills.mjs` | RESULT PASS：技能目录 18 项 / 17 可调用 / 1 仅模型，说明 standard/ptc 新增的两个 agent-preset 技能已加载；探针的精确计数断言同步由 16 改为 18 |
| `--dump-config` | `session` 行 name 为 `@deepseek-ai/dsh-session-store`，存在 `session-data-persisted`；standard / ptc / cordis 三处出现 `customSkillDirs`，minimal 无 skill 行 |
| `pnpm pack` | 生成 `.tmp/dsh-native-tui-0.2.3-alpha.4.tgz`，e2e 以该包安装 |
| 未覆盖 | `fake-tty-tool-details.mjs` 的 PTC 组仍因本机 `sandbox-exec: sandbox_apply: Operation not permitted` 失败（既有边界）；`/workspaces archive-all` 只有单测证据，未在真实 Host 上完成一次成功归档；`fake-tty-skill.mjs` 因未配置模型凭据未进入技能菜单 |

实现偏差：PTC 标题保留 `Ran code · <description>` 前缀，把活动摘要追加在描述之后（`· N commands`），而不是替换 `code`；这样既对齐上游“标题概括子调用活动与次数”，也不破坏既有标题断言。

## 参考

- [alpha.4 发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.3-alpha.4)
- [Session 拆分：mount `dsh-session-store`](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/docs/upgrade-guide/v0.2.3-alpha.3/session-store-package/guide.zh.md)
- [Session data 与构造 API](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/docs/upgrade-guide/v0.2.3-alpha.3/session-data-package/guide.zh.md)
- [Legacy Session 构造器移除](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/docs/upgrade-guide/v0.2.3-alpha.3/session-construction-data/guide.zh.md)
- [tool parent 改为 `parent.token`](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/docs/upgrade-guide/v0.2.3-alpha.3/tool-call-parent/guide.zh.md)
- [Cordis `ctx.emit()` 聚合错误](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/docs/upgrade-guide/v0.2.3-alpha.3/cordis-emit-error-isolation/guide.zh.md)
- [pi-ai 1.8.0 目录变化](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/docs/upgrade-guide/v0.2.3-alpha.3/pi-ai-model-catalog/guide.zh.md)
- [上一轮 alpha.3 方案](design-task-upgrade-dsh-0-2-3-alpha-3.md)

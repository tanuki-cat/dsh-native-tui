# DSH 0.3.0-rc.2 后续功能迁移：官方登录、会话标题与内置 CUA

> 2026-12-14 制定。基线为已完成 `0.3.0-rc.2` 核心迁移的当前工作区；上游待迁移事实以发布 tag `dsh-v0.3.0-rc.2`（`3c8592f541`）与 npm `0.3.0-rc.2` 为准。
> 上游 `master` 多出的 `pi-ai 1.10`、2000px 图片上限与测试注册迁移仍属未发布变更，不纳入本轮。

## 结论

本轮补三项与终端使用强相关的上游能力：

1. **DeepSeek 官方账号登录**：把 `/login` 的 DeepSeek 占位改为真实浏览器 OAuth 登录，复用 base 已挂载的 `deepseekAccount` 与 `llm-deepseek-account` 路由，并接通 Host 的 OAuth 回调服务。
2. **会话标题显示与 `/rename`**：消费 base 已生成的 `title` 投影，在 header、终端窗口标题、`/sessions`、选择器和 `/status` 中显示标题，并新增本地 `/rename <title>` 命令。
3. **内置 CUA 接入**：用 0.3.0 转为内置的 `@deepseek-ai/dsh-cua` 运行时与 `cua-macos` / `cua-windows` 提供方替换实验性 CUA driver，提供应用授权、会话级 `remember`、`cua` 对象与 `cua_run_code`。

三项都只扩展终端前端与 profile 组合，不修改上游包契约，也不引入新的配置格式。

## 基线与证据（2026-12-14 核验）

| 项 | 当前事实 |
| --- | --- |
| 上游版本 | npm `@deepseek-ai/dsh` 的 `latest` / `next` 仍为 `0.3.0-rc.2` |
| base 已挂载但 TUI 未消费 | `session-title` / `session-title-first-prompt-llm`（`packages/bundle/base/cordis.patch.yml:60-72`）、`deepseek-account` / `deepseek-auth` / `llm-deepseek-account`（`:120-127`、`:572-576`） |
| 当前登录占位 | `src/ui/commands/login.ts:10-19` 的 DeepSeek 分支只提示待实现；`tests/login-command.spec.ts` 与 `scripts/fake-tty-login.mjs` 锁定占位文案 |
| 回调载体 | `cordis.patch.yml:55-60` 的 `mcp-oauth-webserver`（`@deepseek-ai/dsh-host-webserver`）默认 `disabled: true`；`deepseek-account` 签入必须在已挂载的 `webServer` 上注册 `/oauth/callback` |
| 当前 CUA | `package.json` 与 `cordis.patch.yml:40-44` 仍挂 `@deepseek-ai/dsh-experimental-computer-use-cua-driver-native`，它只注册 Cua Driver 自己的工具，不提供 0.3.0 内置 CUA 的应用授权/`cua` 对象/`cua_run_code` |
| 内置 CUA 契约 | 上游 `packages/bundle/web-app/cua.patch.yml` 组合 `@deepseek-ai/dsh-cua`、`@deepseek-ai/dsh-cua/runtime-group`、`@deepseek-ai/dsh-computer-use` 与可选平台包 `dsh-cua-macos`（`os: darwin`）/`dsh-cua-windows`（`os: win32, linux`）；`enabled` 默认 `false`，需在组合中开启 |
| 标题服务契约 | `SessionTitleService.rename(session, title)` 校验会话仍为 live、规范化并追加 `session/title`（user 来源，钉住后续自动生成）；投影 `title` 为 client-visible summary key，冷会话可用 `sessionProjections.getProjectionsFromCache(header, ['title'], { acceptLowerFormatVersion: true })` 读取 |
| 账号服务契约 | `DeepSeekAccount.startSignIn(client, callbackOrigin, 'web' | 'desktop')` 立即返回带 `attempt` 的 `AccountView`，之后通过 `getState()` / `watchState()` 观察 `initializing → waiting-browser → exchanging → committing → succeeded`（或 `failed` / `expired` / `cancelled`）；`cancelSignIn(id)` 仅取消指定 attempt；`signOut(client)` 移除本地 grant，远端撤销异步进行 |

## 功能迁移设计

### 1. DeepSeek 官方登录

**入口与语义**

- `/login` 选择器仍保持三个平台，第三项改为 `DeepSeek 官方`（描述“通过浏览器登录官方账号”）；不新增 `/login deepseek` 子命令，保持当前“只接受无参数 `/login` 打开引导窗口”的契约。
- 选择 DeepSeek 后执行终端账号流程：
  1. 未挂载 `deepseekAccount` 时提示该 profile 缺少官方账号服务。
  2. 已登录（`credential-stored`）时读取资料（失败不阻塞）并展示账号名/掩码联系方式；确认后调用 `signOut(metadata)`；有运行中的账号任务（`hasRunningAccountTasks()`）时在确认文案中说明任务会被停止。
  3. 未登录时若账户服务已有活跃 attempt（`initializing` / `waiting-browser` / `exchanging` / `committing`）则沿用其 `authorizeUrl`，否则用当前浏览器可访问的回调 origin 调用 `startSignIn(metadata, callbackOrigin, 'web')`。
  4. 显示 `authorizeUrl` 并尝试用系统浏览器打开；每约 1 秒轮询 `getState()`，仅在阶段或 URL 变化时提示；`Esc` 取消（调用 `cancelSignIn`），超时（10 分钟或 attempt 自带 `expiresAt` 先到者）同样取消并提示。
  5. 终态 `succeeded` 且 `status === credential-stored` 时提示登录成功并提示可用 `/model` 选择 `deepseek-account` 路由；`failed` / `expired` 提示失败码（`no-response` / `network` / `protocol` / `expired` / `storage`），`cancelled` 提示已取消。
- **回调服务**：默认 bundle 启用 `mcp-oauth-webserver`（去掉 `disabled: true`，仍只绑定 `127.0.0.1` 且端口 0），使官方登录和 MCP OAuth 开箱即用；自定义 profile 显式禁用该行时，登录提示启用方法。
- **元数据**：`version` 取自本包 `package.json`，`locale` 取当前运行环境语言（无法确定时 `en-US`），`timezoneOffsetSeconds = -new Date().getTimezoneOffset() * 60`；不包含任何凭据。
- **依赖边界**：命令处理器通过本地结构化接口访问 `ctx.get('deepseekAccount')`、`ctx.get('webServer')`，不直接导入上游 account 运行时实现。

**代码落点**

- 新增 `src/ui/commands/deepseek-login.ts`：账号登录/取消/登出流程与可注入的计时、浏览器打开、元数据依赖。
- 修改 `src/ui/commands/login.ts`、`src/ui/commands/catalog.ts`、`src/ui/commands/services.ts` 与 `router.ts` 接线（`/login` 仍经 `loginCommand`）。
- 调整 `cordis.patch.yml` 的 `mcp-oauth-webserver` 行为默认启用，更新 README MCP OAuth 段与兼容性说明。
- 测试：扩展 `tests/login-command.spec.ts` 覆盖缺服务、缺回调服务、复用活跃 attempt、成功/失败/过期/超时/Esc 取消、已登录确认登出与运行任务提示；新增/更新真实 Host 探针 `scripts/fake-tty-login.mjs`，使用本地 mock Platform + 假浏览器打开命令验证开始登录、回调换取与登出。

### 2. 会话标题显示与 `/rename`

**数据来源**

- 活跃会话通过 `sessionProjections.getProjections(session, ['title'])` 经现有 `readHealthyProjectionValue()` 过滤失败单元。
- 历史会话从 `persistence.list()` 的 header 经 `sessionProjections.getProjectionsFromCache(header, ['title'], { acceptLowerFormatVersion: true })` 读取；投影失败、缺失或缓存不可用时视为无标题，不阻断 `/sessions`。
- `src/runtime/projections.ts` 增加缓存读取 helper，与 live 读取共用 `healthyProjectionValues()` 的失败丢弃逻辑。
- 订阅 `sessionProjections.onEventChanged` 的 `title` 变更与 `session/title` 事件，触发 header/窗口标题重绘。

**展示与命令**

- **Header**：`renderStatusRows` 的 `StatusInput` 增加可选 `sessionTitle`。第一行渲染 `<product title> · <session title>`（有标题时），第二行仍为 Session id；控制字符沿用现有 `sanitizeTerminalText` / 换行压平规则。
- **终端窗口标题**：`terminalWindowTitle(title, cwd, sessionTitle?)` 在保留原 `<product> · <workspace>` 的基础上追加 ` · <sessionTitle>`（标题单独截断，保持旧探针对 workspace 名称的断言）。
- **`/sessions` 与选择器**：列表行在 Session id 后显示标题；选择器在标签显示标题、描述保留 id / cwd / 创建时间，确保 `/resume <id>` 与搜索仍可定位。
- **`/status`**：存在标题时增加 `Title: <title>`。
- **`/rename <title>`**：新增本地命令；空参数提示用法；调用 `ctx.get('sessionTitle').rename(active.agent.session, args)`；空标题/非法标题由服务抛出的错误转为 warning/error notice；成功提示规范化后的标题并 `renderStatus()`。重命名允许在运行中执行（纯日志事件，不中断 turn）。
- **目录与帮助**：`catalog.ts` 的 `LOCAL_COMMANDS` 与 `HELP_LINES` 加入 `/rename`，README 命令表同步。

**测试**

- 新增 `tests/session-title-command.spec.ts`：`/rename` 调用服务、空参数、缺服务、服务拒绝、成功刷新；`readHealthyProjectionValue` / `readHealthyCachedProjectionValue` 对标题投影成功、失败单元与抛错的处理。
- 更新 `tests/status-line.spec.ts`（有/无标题 header 与窗口标题）、`tests/session-picker.spec.ts`（标题标签 + id 搜索）、`tests/commands.spec.ts`（`/sessions`/`/status` 显示标题、冷标题读取）。
- 新增真实 Host 探针 `scripts/fake-tty-session-title.mjs`：`/rename` 后 header、OSC 0 与 `/sessions` 同步更新，`/reload` 后标题仍保留。

### 3. 内置 CUA

**配置与依赖**

- `package.json`：移除 `@deepseek-ai/dsh-experimental-computer-use-cua-driver-native`；在 `dependencies` 增加 `@deepseek-ai/dsh-cua`、保留 `@deepseek-ai/dsh-computer-use`；按上游 web-app 方式在 `optionalDependencies` 增加 `@deepseek-ai/dsh-cua-macos` 与 `@deepseek-ai/dsh-cua-windows`（版本均锁 `0.3.0-rc.2`）。
- `cordis.patch.yml`：删除 `computer-use` 与 `computer-use-cua-driver-native` 两条行；改为上游 `cua.patch.yml` 的终端等价组合：
  - `ui-cua`（`@deepseek-ai/dsh-cua`，非 macOS/Windows 禁用）并设 `config.enabled: true`，保持迁移前“默认提供电脑操作”的行为；
  - `cua-runtime`（`@deepseek-ai/dsh-cua/runtime-group`，`group: true`）包含 `cua-provider-registry`（`@deepseek-ai/dsh-computer-use`）、`cua-macos`（`agentPreset: ptc`，仅 darwin）与 `cua-windows`（`agentPreset: ptc`，仅 win32），三者 `inject: [cuaEnabled]`；不安装桌面专属的 `frame-forwarding`、`app-cast`、`cua-animations`。
- `pnpm-workspace.yaml` 同步新增包的 `minimumReleaseAgeExclude`，重新生成 `pnpm-lock.yaml`；检查平台可选依赖不会在非目标平台阻塞安装。

**终端交互**

- 应用访问授权复用现有 User Questions 审批：`dsh-cua` 通过 `ask_user_question` 的 `approval` intent 与 `remember` 选项请求权限，TUI 已支持 `[ ] Remember my choice for this app` 与持久允许/拒绝标签。
- 新增 `/cua` 本地命令（最小权限与状态入口，不复制 Web 面板）：
  - `/cua` / `/cua status`：读取 `cuaAccess.systemStatus()` 与 `applications()`，显示平台、系统权限状态（macOS：辅助功能/屏幕录制；Windows：桌面锁定/截图/提权）、已保存的始终允许/始终拒绝应用与持久化是否可用；`cuaAccess` 缺失时提示 `ui-cua.enabled` 与 profile 配置。
  - macOS `/cua permission <accessibility|screen-recording>`：调用 `cuaAccess.requestPermission(permission, locale)` 触发原生引导，并重读状态提示结果；`/cua settings <accessibility|screen-recording>` 调用 `openSettings()`。
  - `/cua revoke <index>`：对 `applications()` 中合并后的已保存应用清单按序号调用 `revoke(id)`（如接口提供清除拒绝的方法一并处理），成功后重新显示状态。
  - 不提供 PTC 持久化、系统输入偏好、预览/动画开关（桌面端专属）；`ui-cua.blockSystemInput` 默认值随上游（禁止显式系统输入），需要时可通过 profile patch 配置。
- 工具呈现：`cua_run_code` 和 `cua` 已存在于工具活动分类（`src/ui/tool-activity.ts`），原生 PTC 子调用与顶层工具卡片沿用现有渲染路径。

**代码落点与测试**

- 新增 `src/ui/commands/cua.ts`（`/cua`），更新 `catalog.ts`、`router.ts`、`services.ts` 的结构化 CUA 接口与 README。
- 测试：新增 `tests/cua-command.spec.ts` 覆盖缺失服务、系统权限状态、Windows 状态、申请权限/打开设置、撤销已保存应用与参数错误；更新 `tests/router.spec.ts` / 帮助目录断言。
- 真实 Host 验证：`--dump-config` 断言存在 `ui-cua`、`cua-runtime`、`cua-macos`/`cua-windows` 且无实验 driver；真实 TUI 探针验证 `/cua` 可读状态（无系统权限时安全报错/显示未允许）与 CUA 工具在 Host 中注册。不要求自动化测试实际授权或操作桌面。

## 风险与边界

- **默认监听端口**：启用 `mcp-oauth-webserver` 会绑定 `127.0.0.1:0`。这是本地临时端口，仅用于 OAuth 回调；不暴露外网，无全局 fallback 路由。用户 profile 若仍覆盖 `disabled: true`，登录与 MCP OAuth 继续按提示拒绝。
- **账号登录需要浏览器**：终端只负责打开/打印 URL 并等待回调；用户取消或浏览器失败时不保留伪造登录态。登录成功以 `deepseek-account` 的 `credential-stored` 与 attempt terminal 状态为准；不打印 token。
- **标题缓存可能滞后**：冷会话标题读取的是 projection 缓存；缓存缺失时显示无标题，不读取日志伪造。`/rename` 只对活跃会话有效（服务要求 live session），空标题不写入。
- **CUA 原生组件与系统权限**：npm 发布包携带签名的 macOS helper；源码组合首次激活可能构建 helper并依赖系统权限。自动化测试只验证组合加载、命令与工具注册，不声称完成系统权限授权或真实桌面操作。`optionalDependencies` 在非目标平台不安装对应包。
- **平台限制**：`ui-cua` 与 `cua-runtime` 的平台条件与上游一致；Linux 不启用内置 CUA，`/cua` 在服务缺失时给出明确提示。
- **旧配置**：已自定义引用 `computer-use-cua-driver-native` 行的 profile 在升级后该行将无法解析；升级时移除该覆盖。`mcp-oauth-webserver` 行 id 保留，现有启用覆盖仍兼容。

## 验证与验收

1. `pnpm install --frozen-lockfile`、`pnpm check`（typecheck + 全部 Vitest + build）通过，新增/修改 `src/` 文件保持 ≤ 1,000 行。
2. 官方登录单元测试覆盖 8 条路径；真实 Host 探针 `scripts/fake-tty-login.mjs` 使用本地 mock Platform 完成登录并登出，证据目录记录在 progress。
3. 会话标题单元测试与真实 Host 探针通过：`/rename` 实时更新 header/OSC 0/`/sessions`，新进程 `--resume` 后保留。
4. `--dump-config` 断言 CUA 行组合与契约；`upgrade-core-e2e.mjs` 五预设、registry smoke 与相关真实 Host 探针不回归。
5. 更新 `README.md`、`AGENTS.md`、`docs/progress-dsh-native-tui.md` 与本文件的实施记录。

## 非目标

- DeepSeek 对话导入（`dsh-deepseek-chat-import`）、Goal/Agent Teams UI、消息级反馈、sidechat、远端执行主机不在本轮。
- 不迁移 Web/Desktop 的 CUA 实时预览、边框/指针动画、应用投屏与系统输入偏好面板。
- 不修改 base 已挂载的标题服务行为，不引入新的标题生成策略。

## 参考

- 上游 `packages/bundle/base/cordis.patch.yml`、`packages/bundle/web-app/cordis.patch.yml`、`packages/bundle/web-app/cua.patch.yml`
- 上游 `packages/account/deepseek-account/src/index.ts` 与 `src/types.ts`
- 上游 `packages/session/session-title/src/index.ts` 与 `src/types.ts`
- 上游 `packages/computer-use/cua/src/{index,runtime-group,access,access-types,config}.ts`、`packages/computer-use/cua-macos/src/index.ts`
- 上游 `docs/upgrade-guide/v0.3.0-rc.1/cua-bundle-retired/guide.zh.md`、`docs/upgrade-guide/v0.3.0-rc.2/cua-native-cleanup/guide.zh.md`

## 实施记录

- 2026-12-14 完成实现：
  - 官方登录：新增 `src/ui/commands/deepseek-login.ts`，接线 `/login` 的 DeepSeek 分支；`mcp-oauth-webserver` 随默认 bundle 启用（仍绑定 `127.0.0.1` 端口 0）；`services.ts` 增加账号与 webserver 的本地结构化接口；扩展 `tests/deepseek-login.spec.ts`、`tests/login-command.spec.ts`、`tests/autocomplete.spec.ts` 并重写 `scripts/fake-tty-login.mjs` 为本地 mock Platform + 假浏览器完整回调/登出/取消探针。
  - 会话标题：新增投影缓存读取 `readHealthyCachedProjectionValue` / `readCachedSessionTitle`，`app.ts`、`session-events.ts`、`sessions.ts`、`session.ts`、`status-line.ts` 接入标题显示；新增 `/rename <title>` 并更新命令目录/帮助；新增 `tests/session-title.spec.ts` 与 `scripts/fake-tty-session-title.mjs`，更新 `tests/status-line.spec.ts`、`tests/session-picker.spec.ts`、`tests/router.spec.ts`。
  - 内置 CUA：依赖替换为 `@deepseek-ai/dsh-cua` + 可选平台包，移除实验性 cua-driver；`cordis.patch.yml` 改为 `ui-cua` / `cua-runtime` 组合（默认启用、无桌面预览/动画行）；新增 `/cua` 命令与 `tests/cua-command.spec.ts`，新增 `scripts/fake-tty-cua.mjs`；更新 `pnpm-workspace.yaml` 与 `pnpm-lock.yaml`。
  - 文档：更新 README、AGENTS.md、进度文档与本设计。
- 验证（2026-12-14 实跑）：
  - `pnpm install --frozen-lockfile` 通过；`pnpm check` 通过（151 个测试文件 / 2,235 项测试、类型检查、构建）。新增/修改的 `src/` 文件均 ≤ 1,000 行；基线 `src/runtime/metrics.ts` 未改动。
  - `node scripts/fake-tty-login.mjs` PASS：本地 mock Platform 与 PATH 上的假 `open` 脚本验证 `/login` 选择 DeepSeek、浏览器 URL、Host `/oauth/callback` 回调、资料显示、确认登出，以及 Esc 取消并调用 `auth_cancel`。
  - `node scripts/fake-tty-session-title.mjs` PASS：`/rename` 立即更新 header、OSC 0 与 `/sessions`，新进程 `--resume` 后保留标题。
  - `node scripts/fake-tty-cua.mjs` PASS：内置 CUA 提供方加载，标准预设模型请求包含 `cua_run_code`，`/cua status` 可返回已保存应用状态且参数错误有提示。隔离环境中系统权限状态可能因 helper 未进入 ready 返回 `System permissions unavailable: NATIVE_IO…`，未验证真实桌面授权与操作。
  - `node scripts/fake-tty-context.mjs` 六组 PASS（适配新增 CUA 工具后的整数占比显示）；`node scripts/fake-tty-window-title.mjs` PASS；`node scripts/fake-tty-mcp-oauth.mjs` PASS（打包产物）；`node scripts/fake-tty-question.mjs` 五路径 PASS；`node scripts/fake-tty-preset-locked.mjs` PASS。
  - 打包 `.tmp/dsh-native-tui-0.3.0-rc.2.tgz` 后，`DSH_CLI_ENTRY=/opt/homebrew/lib/node_modules/@deepseek-ai/dsh/lib/bin.js DSH_TUI_TGZ=... DSH_EXPECTED_CORE=0.3.0-rc.2 node scripts/upgrade-core-e2e.mjs` PASS（standard / chat / ptc / minimal / cordis；证据 `/var/folders/zp/qvnwq7f950lgt23nq1ch9r080000gn/T/upgrade-core-6l3Wca`）。
  - 真实 profile 的 `dsh --profile tui --dump-config` 断言通过：`ui-cua` 存在且 `enabled: true`，`cua-runtime` / `cua-provider-registry` / `cua-macos` / `cua-windows` 行存在，无实验性 cua-driver 行，`mcp-oauth-webserver` 默认启用（`127.0.0.1`、`port: 0`）。

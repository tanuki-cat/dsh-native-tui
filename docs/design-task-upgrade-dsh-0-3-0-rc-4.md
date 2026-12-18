# DSH 0.3.0-rc.2 → 0.3.0-rc.4 升级方案

> 2026-12-18 制定。当前 `main` 为 `c304bff`（`dsh-native-tui` 0.3.0-rc.2）。目标为上游 `dsh-v0.3.0-rc.4` 与 npm `@deepseek-ai/dsh@0.3.0-rc.4`。
> [上游完整对比](https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.3.0-rc.2...dsh-v0.3.0-rc.4)

## 结论

- **直接升到 0.3.0-rc.4，不先停在 rc.3**。rc.2 → rc.4 共 102 个提交、86 个非合并提交、725 个文件（+6,521 / −1,703），没有新增或删除包；主要改动在 CUA / app-cast。
- **机械对齐依赖后，现有类型检查与 2,320 个测试通过**：在 `/tmp` 临时副本把全部 `@deepseek-ai/*` 升到 rc.4、Cordis 与 Schemastery 升到 4.2.1 / 3.20.1 后，`pnpm check` 通过（155 文件 / 2,320 用例）。没有必须跟进的新类型报错，但行为变化没有自动迁移。
- **必须实施两处**：  
  1. `presets/chat.patch.yml` 复制的是上游 rc.2 的旧 chat 预设，**不会自动获得 rc.3 的 chat 修复**，需补 `optional-working-directory-context` 与 `tool-registry-native.allow` 两段。  
  2. CUA 审批在 TUI 中会因新默认 `approvalTimeoutMs: 30000` 在 30 秒后自动拒绝，而 TUI 当前不消费 `request.timeout`；需接住超时契约（推荐立即 `holdTimeout`），或显式配置 `approvalTimeoutMs: false`。
- **需要确认的默认变化**：`offerSkill` 默认改 `true`，升级后 `computer-use` skill 会出现在 skill 目录；`approvalTimeoutMs` 是新的默认 30 秒超时。建议接受 `offerSkill`，保留与核心一致；超时按上一节处理。
- 其他官方修复（Windows CUA 释放按键、UWP 窗口识别、macOS 截屏指针等）随 Host 升级自动获得，不需要本仓库代码改动。Web/Desktop 的 app-cast、CUA 动画、虚拟指针不在 TUI 范围。

## 版本口径（2026-12-18 核验）

| 项目 | 结果 |
| --- | --- |
| 本地已安装 | `dsh --version` 与 `@deepseek-ai/dsh-base` 均为 `0.3.0-rc.2`；npm 全局 CLI 0.3.0-rc.2 |
| 目标版本 | npm `@deepseek-ai/dsh@0.3.0-rc.4`（`next` 标签），GitHub release `dsh-v0.3.0-rc.4`；2026-12-17 20:17（北京时间）发布 |
| npm `latest` | 仍为 `0.3.0-rc.3`（12-16）；**不能省略版本号**，否则装到 rc.3 |
| 上游对比基线 | `dsh-v0.3.0-rc.2` → `dsh-v0.3.0-rc.4`；全部直接依赖在 npm 的 rc.4 版本均存在 |
| 本地 core 工作区 | `deepseek-harness` HEAD `9e7a095561` 比 rc.4 tag 多 258 个提交，但包版本仍是 rc.4；这是 master-only，不是已发布契约，勿拿来当验收依据 |
| 依赖变化 | `@deepseek-ai/cordis` 4.2.0 → 4.2.1；`@deepseek-ai/schemastery` 3.20.0 → 3.20.1；cosmokit 1.10.0 → 1.10.1；cordis-plugin-group/include/loader 1.2.0 → 1.2.1 |
| 源码 API | `dsh-agent`、`dsh-llm`、`dsh-session`、`dsh-commands` 等仅包版本变化；实际契约变化集中在 user-questions、working-directory-context、tool-registry-native、tool-bash 与 CUA |

## 上游变更对照

| 上游变更 | 对 dsh-native-tui 的影响 | 处理 |
| --- | --- | --- |
| chat 预设只允许 `web_search` / `web_fetch`，并省略工作目录提示（rc.3 修复） | 本地 `presets/chat.patch.yml` 是 rc.2 的副本，仍会泄漏额外工具 | 手动补两段配置；补严格工具白名单 e2e 断言 |
| CUA `approvalTimeoutMs` 默认 30000（rc.3） | TUI 的 `ui-cua` 提供 `cuaInputPreference`，所以超时生效；当前忽略 `request.timeout`，无倒计时 | `user-questions/request` 中 `holdTimeout`，或给平台 provider 设 `approvalTimeoutMs: false` |
| CUA `offerSkill` 默认 true（rc.3） | 升级后 skill 目录多出内置 `computer-use`；同层同名 skill 由内置覆盖用户目录的同名 skill | 建议接受默认；若不想改变则给 `cua-macos` / `cua-windows` 设 `offerSkill: false` |
| CUA 默认启用 `ui-cua.enabled`（rc.3） | 本仓库 `cordis.patch.yml:42-46` 已显式 `enabled: true` | 无需改动 |
| CUA 首次使用提示（rc.3） | 走 `userQuestions.ask`，在 TUI 会落到普通问答对话框 | 用现有对话框即可；纳入 timeout hold 与验证 |
| `working-directory-context` 新增 `required` 配置（rc.3） | 仅 chat 预设需要 `required:false`，其他预设不变 | 随 chat 预设一起补 |
| `tool-registry-native` 新增 `allow`（rc.3） | 用于限制 chat 工具 | 随 chat 预设一起补 |
| Bash 可以省略 `description`（rc.4） | TUI 的 tool-card 已按可选字段读取 | 无需改动 |
| Windows CUA 释放按键 / UWP 窗口、macOS 截屏指针、app-cast 拖动等修复 | Host 侧自动生效，TUI 无 app-cast UI | 无需移植 |

## 实施步骤

### 1. 依赖、版本与锁文件（必做）

- `package.json`：把插件 `version` 与所有 `@deepseek-ai/dsh*` 精确版本由 `0.3.0-rc.2` 改为 `0.3.0-rc.4`（含 dependencies / optionalDependencies / peerDependencies / devDependencies，共 30 行）；`@deepseek-ai/schemastery` 改 `3.20.1`；dev 的 `@deepseek-ai/cordis` 改 `4.2.1`。peer `~4.2.0` 已覆盖 4.2.1，可保持；想收紧也可写 `~4.2.1`。
- `pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude`：全部 `@deepseek-ai/dsh-*@0.3.0-rc.2` 改 `@0.3.0-rc.4`；Cordis family、cosmokit、schemastery 同上改到新版本。本次包集合未增删，无需新增包名；若 lock 中出现未列出的新条目再补。
- 用 `pnpm install` 重新生成 `pnpm-lock.yaml`（若最小发布年龄拦新包，可临时 `PNPM_CONFIG_MINIMUM_RELEASE_AGE=0 pnpm install`），不要手改 lock；随后 `pnpm install --frozen-lockfile` 验证。
- 验收：`grep -c '0.3.0-rc.2' pnpm-lock.yaml` 为 0；`pnpm why @deepseek-ai/cordis` / `schemastery` 只解析到 4.2.1 / 3.20.1。

### 2. 对齐 chat 预设（必做）

在 `presets/chat.patch.yml` 的 `config.plugins` 中，按上游 rc.4 原样加入：

```yaml
          - id: optional-working-directory-context
            name: '@deepseek-ai/dsh-working-directory-context'
            config:
              required: false
```

位置在 `persona` 之后、`latest-reminder` 之前；以及：

```yaml
          - id: tool-registry-native
            name: '@deepseek-ai/dsh-tool-registry-native'
            config:
              allow: [web_search, web_fetch]
```

位置在 `latest-reminder` 之后、`tool-web` 之前。该修复只在上游 web-app / sdk-preset 的 chat 文件里，TUI 的本地副本不会自动继承。

测试：`scripts/upgrade-core-e2e.mjs` 的 chat 分支在现有黑名单之外，补 `toolNames.every(name => name === 'web_search' || name === 'web_fetch')`，并断言请求文本不含 `Current working directory`；再确认 standard / ptc / minimal / cordis 预设不变。

### 3. CUA 超时与首次使用提示（推荐必须处理）

rc.3 的 `userQuestions.ask({ timeoutMs })` 会在请求事件中带 `timeout: { id }`，Host 默认 30 秒到期后以 `ASK_TIMED_OUT` 失败（CUA 映射为 `APP_ACCESS_TIMED_OUT` / `SYSTEM_INPUT_APPROVAL_TIMED_OUT`）。当前 `src/ui/app.ts:477-485` 的 `user-questions/request` handler 只读 `request.questions` / `request.signal`，没有消费 `timeout`。`cordis.patch.yml:42-66` 挂载了 `ui-cua` 并提供了 `cuaInputPreference`，所以该 30 秒超时在 TUI 会生效，用户会看到弹窗在未显示倒计时的情况下消失。

**推荐做法（保持 rc.2 的阻塞等待语义）**：在 `user-questions/request` handler 中，若 `request.timeout !== undefined`，先调用 `host.userQuestions.holdTimeout(agent, request.timeout.id)`（owner 是当前请求的 agent）；返回 `true` 即永久取消本次超时，返回 `false` 说明已过期/非 owner，沿现有 signal 中止流程即可。TUI 对话框只在当前活跃 Session 中显示并阻塞输入，不存在 Web 多标签的无人值守场景，可视为 attended。无需实现 `watchTimeout` 倒计时。

- 在 `showQuestionBatch` 之前处理 timeout；不改变普通无 timeout 的问答路径。
- 补单测：有 `request.timeout` 时恰好调用一次 `holdTimeout` 且不调用 `watchTimeout`；无 `timeout` 时完全不调用。失败或抛错记录 debug，不阻塞问题显示。
- 若产品决定保留自动拒绝，则需接 `watchTimeout`：显示剩余秒数（`showChoice` / `showApprovalChoice` 需可重绘标题），用户首次键盘操作或切换会话后 `holdTimeout`；stream 失败时按 `remainingMs` 本地倒计时等 `holdTimeout` 确认。这是更大的 UI 改动。
- 更小的退路：在 `cordis.patch.yml` 的 `cua-macos` / `cua-windows` 两个 provider config 中设 `approvalTimeoutMs: false`。注意该字段属于 CUA provider 的 `CuaConfig`，**不要写进 `ui-cua` 的 config**（那边是 `enabled` / `block*`）。
- 首次使用提示：新增的 `cua-first-use` 问题会经普通 `userQuestions.ask` 进入当前 TUI 问答界面（无 `intent`）。现有「Got it」选项即可，确认上面 hold 覆盖它；若需要 Web 的专属首次使用卡片/倒计时，再按问题 id 或文本定制。

### 4. offerSkill 默认值（需确认）

按核心默认接受：在 `cordis.patch.yml` 不写 `offerSkill`。升级后每个启用 `ui-cua` 的平台会有内置 `computer-use` skill（会出现在 `/` 菜单和 skill 目录）。若要保持 rc.2 行为，则在 `cua-macos` / `cua-windows` 的 config 加 `offerSkill: false`（同样不是 `ui-cua`）。

### 5. 文档与测试基线

- `README.md:24` 的 `dsh` 版本、`README.md:726-745` 的兼容性段落补 rc.4 口径：新默认超时、offerSkill、chat 预设修复与旧 `ui-cua.enabled` 说明；更新 `AGENTS.md` 里的 `.tgz` 示例版本。
- 若用文档链接，补 `docs/design-task-upgrade-dsh-0-3-0-rc-4.md` 到 README 的方案列表。
- 通过验证后再在 `docs/progress-dsh-native-tui.md` 记录实跑输出与证据目录；不要把预检写成通过。
- 更新 `package.json` 版本后 `scripts/registry-install-smoke.mjs` 默认会装 0.3.0-rc.4；不再需要单独的版本参数。

## 验证与放行

### 已做的临时预检（未改当前工作树）

- `/tmp/dsh-native-tui-rc4-probe` 只做依赖机械对齐：`pnpm check` → **155 文件 / 2,320 用例全通过**（typecheck + test + build）。
- `node scripts/registry-install-smoke.mjs --version 0.3.0-rc.4` → 退出 0（npm 安装、Loader 解析、CLI `--version` 为 0.3.0-rc.4）。
- `DSH_EXPECTED_CORE=0.3.0-rc.4 node scripts/upgrade-core-e2e.mjs`：standard 与 chat 通过；ptc 阶段因当前执行环境 `sandbox-exec: sandbox_apply: Operation not permitted` 中断（环境限制，非断言回归），需在能运行 `sandbox-exec` 的正常终端 / CI 对五预设重跑后再放行。

### 实施后必须实跑

1. `pnpm install --frozen-lockfile`；`pnpm check`（当前基线 155 文件 / 2,320 用例，准确数以实跑为准）。
2. `node scripts/registry-install-smoke.mjs --version 0.3.0-rc.4` 取得真实 rc.4 CLI；`pnpm pack --pack-destination .tmp` 得到 `dsh-native-tui-0.3.0-rc.4.tgz`；设置 `DSH_CLI_ENTRY`、`DSH_TUI_TGZ`、`DSH_EXPECTED_CORE=0.3.0-rc.4` 跑 `scripts/upgrade-core-e2e.mjs`，五预设全部通过。
3. chat e2e 断言：发送的 `tools` 只有 `web_search` / `web_fetch`（含被其他插件注册的工具时必须为空集），且没有 `Current working directory` 运行时提示。
4. 针对 `request.timeout` 的单测或 fake-TTY 探针通过：`holdTimeout` 被调用、无 timeout 时不变；首次 CUA `getApp` 的 `cua-first-use` 提示可通过普通问答确认。
5. `--dump-config` 断言：五个 preset 的 order 不变，chat 含两段新 row；`ui-cua.enabled: true` 未被覆盖；timeout 只落在 provider config（如设 false）。
6. lock 检查：无 `0.3.0-rc.2` 残留、无 Cordis 4.2.0 / Schemastery 3.20.0；`pnpm why` 只得到目标版本。

## 风险与回滚

- **最容易漏的是 chat 预设**：只升依赖不补配置时 core 的修复不会生效；只用 e2e 原有的 9 个工具黑名单也发现不了 `cua` 等额外工具泄漏，因此必须补「只允许 web_search / web_fetch」的断言。
- **CUA 超时是行为回归点**：不处理时，TUI 的 CUA 授权弹出 30 秒后会无声消失（并报 `APP_ACCESS_TIMED_OUT`）。推荐 `holdTimeout` 保持旧语义；若不接受，显式 `approvalTimeoutMs:false` 并写进兼容性说明。
- **skill 优先级**：`offerSkill:true` 使内置 `computer-use` 在同类层覆盖用户目录同名 skill（项目内同名仍优先）；有自定义同名 skill 的用户需知悉。
- **版本口径**：npm `latest` 是 rc.3，必须指定 `0.3.0-rc.4`；本地 core master 比 rc.4 tag 多 258 个提交，不能把 master-only 当成已发布变更。
- 回滚：rc.4 没有 Session 格式版本变化，回滚时把 `package.json` / `pnpm-lock.yaml` / `pnpm-workspace.yaml` / `presets/chat.patch.yml` / TUI 代码与 profile 配置同批退回 0.3.0-rc.2，并备份 `$DSH_HOME` 的 profiles 与 sessions 后再升级。

## 非目标

- 不移植 Web/Desktop 的 app-cast、CUA 动画、虚拟指针、Windows 截图修复的 UI 部分；升级 Host 即可获得 CUA 侧修复。
- 不实现 Web 的首次使用卡片和倒计时动效；先用现有问答界面与 `holdTimeout`。
- 不升级 `@earendil-works/pi-tui`、不改 Node 版本、不吸收本地 core master 中 rc.4 之后的提交。

## 参考

- [v0.3.0-rc.3 发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.3)
- [v0.3.0-rc.4 发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.4)
- [rc.2…rc.4 完整对比](https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.3.0-rc.2...dsh-v0.3.0-rc.4)
- 上游升级指南（tag 路径）：`docs/upgrade-guide/v0.3.0-rc.2/cua-default-enabled/guide.zh.md`、`computer-use-skill/guide.zh.md`、`chat-tools/guide.zh.md`
- 本地关键文件：`package.json`、`pnpm-workspace.yaml`、`presets/chat.patch.yml`、`cordis.patch.yml:42-66`、`src/ui/app.ts:477-485`、`src/ui/dialogs.ts:897-908`、`src/ui/question-approval.ts`

## 实施记录（2026-12-18）

- 已实施：`package.json` / `pnpm-workspace.yaml` / `pnpm-lock.yaml` 对齐 rc.4；chat 预设补两段 rc.3 修复；新增 `src/ui/question-timeout.ts`，在 `src/ui/app.ts` 的 `user-questions/request` handler 对当前 agent 的 timeout 调用 `holdTimeout`；接受 CUA `offerSkill` 与 `approvalTimeoutMs` 默认值；新增 `tests/question-timeout.spec.ts`（4 项）。
- 已实跑：`pnpm install --frozen-lockfile`、`pnpm check`（156 文件 / 2,324 项测试，typecheck + build）通过；`node scripts/registry-install-smoke.mjs` PASS（`.tmp/registry-install-MwC0eV`）；`DSH_EXPECTED_CORE=0.3.0-rc.4` 的五预设 `upgrade-core-e2e.mjs` PASS（证据 `/var/folders/zp/qvnwq7f950lgt23nq1ch9r080000gn/T/upgrade-core-FqBO4X`）；`fake-tty-question.mjs` 六个场景 PASS（含新增 `timeout-held`，等待 1.7 秒仍可回答）；`fake-tty-cua.mjs` PASS（`.tmp/cua-probe-FAqGGn`）；`--dump-config` 核对 chat 新行并确认 `ui-cua.enabled: true`、provider config 未改；`git diff --check` 通过。
- chat e2e 断言收紧为只允许 `web_search` / `web_fetch` 的非空子集（mock 环境只暴露 `web_fetch`），并断言不含 `Current working directory:` 上下文。
- 未覆盖：真实桌面系统权限与 CUA 桌面操作（沿用既有边界）；未重跑全部 100 个 fake-TTY 探针。


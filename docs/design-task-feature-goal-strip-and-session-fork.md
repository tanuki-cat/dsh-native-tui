# DSH 0.3.0-rc.2 后续功能迁移：Goal 状态条与会话分支 `/fork`

> 2026-12-14 制定。基线为已完成官方登录、会话标题与内置 CUA 迁移的当前工作区；上游契约以发布版 `0.3.0-rc.2` 为准。

## 结论

- **Goal 状态条**：Host 的 goal 栈已经通过 base 和 `standard` / `ptc` / `cordis` 预设挂载；TUI 的 host-command 通路也已能调用 `/goal`。当前缺的是持续可见的 durable 状态：会话日志中的 `goal` 投影、进程内 `goals.get(agent)` 的 `activation` 都没有被 TUI 消费。本轮在输入区上方新增只读 Goal 状态条，显示目标、阶段、轮数与 activation，不复制 Web 的编辑/暂停/清除动作；这些动作继续由宿主 `/goal` 命令提供。
- **会话分支 `/fork [event-seq]`**：Web 通过 `SessionController.fork` 从某个已完成回合分叉；但该 Remote 方法会自己 `createFromData` 并丢弃返回的 AgentHandle，再分配 `session-<uuid>` ID，不能直接接上 TUI 的 owned-handle 切换与 `native-tui-` 所有权筛选。本轮新增本地命令与 `forkHostSession`：复用同一默认边界规则和 `Session.readonlyView().fork` + `agents.createFromData`，得到终端拥有的 child handle、`native-tui-*` ID 与 `parentSession`；默认在最近一个完整回合后分叉并切换到子会话，也可给出现有事件 seq 作精确切点。fork 子会话继承原标题，因此需做标题去重（末尾 `(N)` 递增）。
- **Todo 与 Goal 的结合审查**：结论是**放在同一个输入区上方 dock 中纵向并列，但不合并状态机**。Goal 在空闲、暂停、受阻时都还要显示，Todo 只在 turn 进行中显示并有 2 秒完成停留；两者生命周期不同。本轮新增独立 `GoalPanel`，复用 Todo 的 `•` heading 语法、宽度裁剪与头部样式，固定放在 `TodoPanel` 之上：Goal 是“要去哪里”，Todo 是“这一轮做到哪”。不改变现有 TodoPanel 的任何行为或全部旧断言。

## 基线与证据（2026-12-14 核验）

| 项 | 当前事实 |
| --- | --- |
| Goal host 栈 | base 挂载 `goal` 与 `goal-round-driver`；`standard` / `ptc` / `cordis` 预设含 `command-goal` / `tool-goal`（`presets/standard.patch.yml:47-50`、`presets/ptc.patch.yml:47-50`、`presets/cordis.patch.yml:43-46`）；`chat` / `minimal` 本来就不提供这些工具。 |
| Host 命令入口 | `src/ui/app.ts:114` 把 `host.commands.list(active.agent)` 与本地命令一并交给补全；`src/ui/commands/router.ts:335` 的兜底调用 `commands.execute` 转发 `/goal`。 |
| 当前缺口 | `src/ui/session-events.ts:67-75` 只订阅 `todos` 与状态行键（contextPressure / contextBreakdown / sessionStats / workingDirectory / title），没有 `goal`；`src/ui/app.ts:313-323` 只同步 todo，没有 goal 状态。 |
| Goal 数据契约 | `GoalService.get(agent)` 同步返回 `GoalView`（objective、phase、roundsStarted、maxGoalRounds、blockedReason、activation）；session projection `goal` 不含 process-local activation。`goal/activation-changed` 只在 activation 真正变化时发出。 |
| 现有 Todo 渲染 | `src/ui/todo-panel.ts:38-138`：仅 `running && tasks.length > 0` 时渲染；头部 `• Todo X/Y steps` + 最多 3 条 in_progress/pending 任务；全部完成停留 `COMPLETED_LINGER_MS=2000`；`setRunning(false)`（turn 结束）立即隐藏。`app-lifecycle.ts:168,180` 把它放在 composerGap 与 waitStatus 之间。 |
| 会话分支语义 | `SessionController.fork(request)`（`packages/api/session-controller/src/index.ts:270`）默认取最近完整回合前缀；其 `latestCompletedPrefixBoundary` 在最后 `turn/end` 后包含独立事件，遇到下一 `turn/start` / appended `user/message` / `agent/inbox/spliced` 即止。 |
| 为什么不能直接复用 | `SessionController.fork` 调 `agents.createFromData(...)` 后丢弃 `AgentHandle`，child 已 live，TUI 再 `resumeHostSession` 会报 “already owned by an active write handle”；它的 `session-<uuid>` ID 也会被 `ownStoredSessions` 的 `native-tui-` 前缀滤掉。TUI 必须自己持有 handle 并分配前缀 ID。 |
| TUI 当前缺口 | `src/ui/commands/catalog.ts` 的 LOCAL_COMMANDS 无 `/fork`，`router.ts` 无对应分支；全仓库无会话 fork 调用。 |
| fork child 数据 | fork 的 child header 继承 cwd 且 `isSeeded: true`；本轮 `forkHostSession` 还会写 `parentSession`（SessionHeaderMeta 合法字段），并把 `agentPreset` 设为源会话的 resolved preset。 |

## 设计

### 1. Goal 状态条

- 新增 `src/ui/goal-panel.ts`，实现 pi-tui `Component`。`setGoal(value: unknown)` 容忍缺失/畸形快照并隐藏，返回是否发生变化；不产生计时器，不修改 goal。
- 渲染规则：
  - `phase === 'active' && activation === 'disarmed'` → `• Goal active (disarmed) · N/M rounds`；其余阶段为 `Goal active` / `Goal paused` / `Goal blocked`。
  - 第二行显示 objective（`toolLabel` 折成单行，160 字符上限后由 `truncateToWidth` 按终端宽裁剪并加 `…`）。
  - `blocked` 且有 `blockedReason.message` 时增加一行 `  <message>`（标题已说明 blocked，不再重复前缀）。
  - `goal === null`、`phase === 'complete'` 或畸形值不渲染。
  - 所有行经 `truncateToWidth`；暗/亮主题复用 `activityHeading`，blocked 用 warning 色；纯色主题 strip ANSI 与 Todo 一致。
- 与 Todo 的合并结论（**不合并状态机**）：GoalPanel 独立组件、独立 `setGoal`。布局中放在 `TodoPanel` 之上。Goal 在 turn 结束后保留；Todo 仍按旧规则在 turn/end 立即隐藏、完成后停留 2 秒。共享的只有视觉语法和 dock 位置。
- 数据接线：
  - `app.ts` 的 `syncGoal()` 每次调用 `host.get('goals')?.get(active.agent)`；异常/缺服务时隐藏并记 debug 日志。
  - `session-events.ts` 在 `sessionProjections.onEventChanged` 的键含 `goal` 时 `syncGoal()`；同时订阅 `goal/activation-changed`，仅当 `payload.sessionId === 当前 session id` 时重读；`subscribeActive()` 开始处先同步一次，`clearSubscriptions()` 清空旧 Goal。
  - 因 `goal` 投影在 `roundsStarted` 改变时也会变，轮数更新不需要额外监听 turn 事件。
  - `/goal`（宿主命令）已有的文本输出、自动轮次与完成状态仍原样保留；本轮只加持续状态显示。

### 2. `/fork` 会话分支

**命令语法**

- `/fork`：`forkHostSession` 用 `latestCompletedPrefixBoundary(events)` 取最近完成回合边界，与 SessionController 的默认规则一致；
- `/fork <event-seq>`：非负安全整数，要求该 seq 在源事件日志中存在；非法参数给 usage warning，不创建 fork。
- 当前 agent 正在运行时拒绝：`Wait for the running turn to finish before /fork, or run /cancel first.`（沿用 `/new`、`/resume` 的防丢工作规则）。
- `forkHostSession(ctx, source, atSeq?)`：读源事件快照→边界→`source.agent.session.readonlyView().fork(childId, { at, meta: { parentSession: source.id, agentPreset } })`→`ctx.agents.createFromData(...)`→`wrap(handle)`。child 用 `native-tui-<uuid>`，所以 `/sessions` 的现有所有权筛选无需放宽。
- 成功后立即用 `switchTo(async () => child)` 切换到子会话；父会话与全部事件保留。失败用 `Could not fork session: <message>` 提示，不切换。

**标题去重**

- fork 会复制原 session log 的 `session/title`，先读取当前标题（`readSessionTitle`）与其它已存会话标题（缓存投影）；写入子会话标题为在源标题末尾递增的 `(N)`：`Name (1)`、`Name (2)`……；沿用上游规则，支持半角/全角括号并跳过已占用的标题。没有源标题时不改名。
- child 创建后、切换前调用 `sessionTitle.rename(child.agent.session, forkTitle)`；改名失败只记 warning，不回滚 fork。
- 复用 `sessionTitle` 的校验（空标题/控制字符会抛错），不自行构造非法标题。

**子会话的 `/sessions` 展示**

- `forkHostSession` 为 child 生成 `native-tui-<uuid>`（与 `createHostSession` 相同前缀）并写 `parentSession: source.id`；`ownStoredSessions` 的现有门禁不用改，`/sessions` 与 Alt+S 选择器天然可见。
- 没有复用 SessionController 的 `session-*` childID，避免放宽所有权筛选或让其他前端的普通 fork 混入列表。

**入口与文档**

- `src/runtime/session-fork.ts` 导出 `latestCompletedPrefixBoundary` 与 `nextForkTitle`；`src/runtime/agent.ts` 导出 `forkHostSession`；`src/ui/commands/sessions.ts` 导出 `forkCommand(ctx, args, switchTo, forkHost?)`（`forkHost` 默认 `forkHostSession`，供测试注入）。
- `src/ui/commands/services.ts` 补 `GoalService` 的结构化接口。`catalog.ts` 的 LOCAL_COMMANDS / HELP_LINES 加入 `/fork [event-seq]`；`router.ts` 加 `case 'fork'`，running 守卫在 `forkCommand` 入口。
- README 命令表、特性段、已知差距与兼容性说明；progress 记录实施与验证。

### 3. 为什么不是直接把 Goal 加进 TodoPanel

- TodoPanel 的 `setTodos`/`setRunning` 与 `COMPLETED_LINGER_MS` 是 turn-local 语义：`turn/end` 会强制隐藏并清空完成停留；Goal 必须跨 turn 显示，且 active-disarmed、paused、blocked 要在 idle 时仍可见。
- 合并后将出现至少三处例外分支（running=false 也显示 goal、goal 变更不应被 completed linger 清掉、goal 完成与 todo 完成独立）。这会破坏现有 TodoPanel 的状态测试与直觉边界，且违反最小改动原则。
- 采用独立 `GoalPanel` 同 dock 相邻：`composerGap → GoalPanel → TodoPanel → waitStatus → editor → status`。二者均为 `basis: auto`；全隐藏时占用 0 行。`GoalPanel` 使用和 Todo 相同的 `•` 行首、同样的宽度裁剪，做到视觉一体但状态各自独立。

## 验证与验收

1. 新增 `tests/goal-panel.spec.ts`：空/完成/畸形隐藏；active(armed/disarmed)、paused、blocked + blocker 文案；rounds；变化检测；宽度裁剪；控制字符清洗；与 Todo同时存在时的行序与独立隐藏。
2. `tests/session-events.spec.ts`：projection 的 `goal` 键触发 `syncGoal`，`goal/activation-changed` 只对当前 session 触发；现有 todo 断言不回归。
3. 新增 `tests/session-fork.spec.ts`：默认/显式 seq fork；非法参数；运行中拒绝；forkHost 失败不切换；成功切换 owned child；标题 `(1)`/`(2)` 去重与 rename 失败 warning；默认边界 helper。
4. 真实 Host 探针：`scripts/fake-tty-goal.mjs`（`/goal` 后出现 Goal 状态条，轮数耗尽显示 blocked + blocker 文案，`/goal clear` 后消失，`/goal pause` 后显示 paused 并跨 `--resume` 保留）与 `scripts/fake-tty-fork.mjs`（无完成回合报错、非法参数提示、完成回合后 `/fork` 切换 child、`/sessions` 能看到 child、child 请求含父历史、再次 fork 产生 `(2)` 标题）。使用本地 mock provider，不依赖真实凭据。
5. `pnpm check`（typecheck + 全量 Vitest + build）通过；`git diff --check` 通过；文件 ≤ 1000 行。

## 风险与边界

- GoalPanel 是只读展示：不提供暂停/恢复/编辑按钮；动作仍用宿主 `/goal`。`goal` 投影错误时隐藏，不显示陈旧状态；读取 `goals.get` 抛错仅记 debug。
- activation 是 process-local：恢复会话后 active 目标可能是 `disarmed`，状态条明确显示 `(disarmed)`，需要 `/goal resume` 重新武装。
- fork 在 running 时禁止以避免切换取消 in-flight turn；显式 `atSeq` 先由 `forkHostSession` 校验必须指向现有事件，再交给 `buildForkCreation` 校验边界。
- 标题去重 best-effort：`sessionPersistence.list`/投影不可用时用原继承标题，不阻止 fork。
- fork child 的 `parentSession` 提供持久血缘；`isSeeded` 与 inheritedEventCount 由 SessionData 的 `buildForkCreation` 写入。没有 clone 方 `origin: side` 的行为；side 语义与普通分支保持独立。

## 参考

- 上游 `packages/goal/goal/src/{index,types}.ts`、`packages/client/ui-goal/src/client/GoalBar.tsx`
- 上游 `packages/api/session-controller/src/{index,commands,types}.ts`、`packages/core/session-data/src/data.ts`（`ReadonlySessionData.fork` / `buildForkCreation`）、`packages/core/agent/src/index.ts`（`createFromData`）、`packages/client/ui-chat/src/client/apply.ts`（branch 动作）
- 本仓库 `src/ui/todo-panel.ts`、`src/ui/goal-panel.ts`、`src/ui/session-events.ts`、`src/ui/app.ts`、`src/runtime/session-fork.ts`、`src/runtime/agent.ts`、`src/ui/commands/sessions.ts`、`src/ui/commands/router.ts`、`src/ui/commands/catalog.ts`

## 实施记录


- 已实现 `src/ui/goal-panel.ts` 与 `GoalPanel`，并在 `app-lifecycle.ts` 的 fullscreen VStack 和 main-screen 中插到 `TodoPanel` 上方；`app.ts` 的 `syncGoal` 使用 `goals.get(active.agent)`，`session-events.ts` 监听 goal projection 与 `goal/activation-changed`。
- 已实现 `src/runtime/session-fork.ts`（`latestCompletedPrefixBoundary`、`nextForkTitle`）与 `src/runtime/agent.ts` 的 `forkHostSession`（`readonlyView().fork` + `agents.createFromData`，native-tui id、parentSession、源 preset）。`sessions.ts` 的 `forkCommand` 负责参数校验、运行中守卫、标题去重和 `switchTo`；`catalog.ts` / `router.ts` 已接 `/fork [event-seq]`。
- 验证：`pnpm check` 通过（153 个测试文件 / 2,255 项测试、typecheck、build）；`node scripts/fake-tty-goal.mjs`、`node scripts/fake-tty-fork.mjs` PASS；回归 `fake-tty-todo-list.mjs`（四配置）与 `fake-tty-context.mjs`（六配置）PASS；`git diff --check` 通过。
- 本轮未修改 TodoPanel 的状态机：Goal 与 Todo 只共享 dock 位置和 `•` 渲染语法。

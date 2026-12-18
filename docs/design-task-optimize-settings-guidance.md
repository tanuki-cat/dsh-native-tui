# Settings 引导页体验优化

日期：2026-12-15；状态：已实施

## 目标与现状

`/settings` 已经是字段覆盖完整、可暂存并可一次保存的引导式 SettingsList 页面，但实际帧仍有几处让人不知道下一步做什么：

- 标题只报 `N pending changes`，顶部没有说明“先编辑、再 Save and apply”的流程，底部还重复了 SettingsList 自带的按键提示。
- 字段说明只区分“是否 profile override”，看不到暂存前后的值；编辑后只有标题计数变化，列表里没有标记。`thinkingDisplay` 与 legacy `showReasoning` 的先后关系也未说明是否生效。
- 选择子菜单里的 hidden / compact / detailed 只有 `current · live` / `set · live`，没有解释值意味着什么；文本输入子菜单打开后，字段说明、默认值、可供选择的 preset / 最近 session 都看不到。
- 列表固定只显示 11 条，48 行终端明明能放下 15 条却需要滚动；空搜索框只有一个 `>`，没有提示它是筛选器。
- 已有 override 的字段重新选中同一个值时，也会出现 `1 pending change` 的幽灵改动；重置后重新打开子菜单，选中的是默认值选项而不是 `Use default`。

## 实施方案

1. `settings-panel.ts` 的 `SettingsPanelSpec` 增加可选动态 `guide`；`hint` 与条目的 `description` 可以是函数。`SettingsPanel` 用 getter 保留动态 description，让标题下方的引导语、字段说明和底部提示随 draft 变化；给内部搜索 Input 设置 `search: `、`type to filter settings` 和暗色占位样式。
2. 移除“每项按两行预算 + 固定 11 条上限”的保守算法。`fitList` 从全部条目（最多 20 条）开始，根据真实的当前 description 换行后高度逐条收缩，直到 body 不超过 overlay 可用高度；因此高终端可一次看到全部 15 条，矮终端仍不会溢出。
3. `settings-tui.ts` 的字段说明改为 `describeTuiSetting`：先显示 section / 生效时机，再显示 `Using default`、`Profile override`、`Pending change: old → new` 或 `Pending reset: old → new (default)`，最后是原字段说明与 Host 建议。`showReasoning` 在 Thinking display 显式设置时标 `Inactive while Thinking display is set.`，反之 Thinking display 标 `Falls back to Show reasoning.`。
4. 值选择子菜单增加逐项 `optionHelp`（reasoning / code execution / theme）；文本子菜单显示默认值、字段说明、`Recent sessions` / `Available presets`。列表中的值以 ` *` 标记暂存项，底部固定说明 `* marks a staged edit · Host settings edits all plugin namespaces`；顶部 guide 在无暂存时说明先编辑再保存，有暂存时引导审阅并 Save and apply / Discard changes。
5. 暂存策略：任意字段重选当前 baseline 都清掉对应草稿（包括已有 override 的字段），不再产生幽灵 pending；`Use default` 的子菜单选中项由 `unset` 状态决定，reset 后不会误选到同值的普通 option。文字输入在 reset 后为空输入框。Host 给出的 session / preset hint 先经 `sanitizeTerminalText` 净化。无暂存时 Save / Discard 的字段说明改为直接提示 Nothing staged yet / Nothing to discard yet。

## 影响范围与约束

只改 TUI Settings 的呈现、暂存判断和提示文案；不新增配置键、Host 服务、协议或依赖，不改变 settings 写入格式、revision 冲突重试及 `/settings host` 的编辑器。字段说明仍在 overlay 宽度内换行，`plain` 主题不增加 ANSI 样式，modified 文案不含用户输入的控制序列。`src/ui/settings-panel.ts` 与 `src/ui/commands/settings-tui.ts` 均低于 1000 行。

## 验证与验收

- `tests/settings-tui.spec.ts`：选项说明完整覆盖，default / override / pending / reset 描述，legacy reasoning 提示，Host suggestion，`*` 标记和两态 guide；override 重选 baseline 不产生草稿；reset 后 `Use default` 仍是选中项，文本子菜单含 default / preset context。
- `tests/settings-panel.spec.ts`：搜索占位可见，guide / hint / description 逐帧重读；48 行 120 列终端可直接显示 15 条而不滚动，且高度不超过 overlay 限制；既有的 12 行矮终端回归保持通过。
- `pnpm check`：155 个测试文件 / 2,320 项测试通过（typecheck、build）。
- `node scripts/fake-tty-settings-guided.mjs`：真实 Host PASS；`GUIDE_COPY` / `SEARCH_PLACEHOLDER` / `PENDING_DESCRIPTION` / `STAGED_MARKER` / `SAVED_NOTICE` 均为 true，patch 写入 `thinkingDisplay: compact`。
- `node scripts/fake-tty-settings-title.mjs`：真实 Host PASS；`SAVED_NOTICE` true、`HEADER_LIVE` true、`PATCH_TITLE` 为 `Probe Title`（同时移除了该探针对旧滚动指示 `(1/` 的依赖）。
- `git diff --check` 通过。

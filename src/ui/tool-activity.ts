/**
 * Groupings of built-in tools into the activity a program call's sub-calls
 * share. A compact program card names that activity and its count.
 *
 * @module dsh-native-tui/ui/tool-activity
 */

/** What a group of related tools does. */
export type ToolActivity = 'read' | 'search' | 'edit' | 'commands' | 'web' | 'agents' | 'plan' | 'questions'
  | 'tasks' | 'sessions' | 'computer' | 'browser' | 'messages' | 'skills' | 'deliverables' | 'plugins' | 'workflows'

/** Wire tool name -> activity, for tools with a fixed name. */
const TOOL_ACTIVITIES: Readonly<Record<string, ToolActivity>> = {
  read: 'read',
  read_image: 'read',
  grep: 'search',
  glob: 'search',
  lsp: 'search',
  write: 'edit',
  edit: 'edit',
  apply_patch: 'edit',
  str_replace_editor: 'edit',
  document_render: 'edit',
  document_convert: 'edit',
  document_recalculate: 'edit',
  // Earlier names of the document tools, in older Sessions.
  office_render: 'edit',
  office_convert: 'edit',
  office_recalculate: 'edit',
  bash: 'commands',
  pwsh: 'commands',
  exec_command: 'commands',
  write_stdin: 'commands',
  terminal_open: 'commands',
  terminal_read: 'commands',
  terminal_send: 'commands',
  terminal_list: 'commands',
  terminal_signal: 'commands',
  terminal_close: 'commands',
  user_terminal_list: 'commands',
  user_terminal_read: 'commands',
  run_code: 'commands',
  cua_run_code: 'commands',
  web_search: 'web',
  web_fetch: 'web',
  subagent: 'agents',
  list_subagent_models: 'agents',
  list_agents: 'agents',
  send_message: 'agents',
  session_send_message: 'agents',
  interrupt_agent: 'agents',
  wait_agent: 'agents',
  spawn_teammate: 'agents',
  todo_write: 'plan',
  create_goal: 'plan',
  get_goal: 'plan',
  update_goal: 'plan',
  exit_plan_mode: 'plan',
  team_task_create: 'plan',
  team_task_get: 'plan',
  team_task_update: 'plan',
  team_task_list: 'plan',
  timeline_pull: 'plan',
  timeline_read: 'plan',
  timeline_reply: 'plan',
  timeline_tasks: 'plan',
  timeline_tree: 'plan',
  ask_user_question: 'questions',
  request_user_input: 'questions',
  schedule_create: 'tasks',
  schedule_list: 'tasks',
  schedule_view: 'tasks',
  schedule_edit: 'tasks',
  schedule_delete: 'tasks',
  schedule_update: 'tasks',
  job_list: 'tasks',
  job_output: 'tasks',
  job_kill: 'tasks',
  session_event_read: 'sessions',
  session_event_search: 'sessions',
  session_event_trace: 'sessions',
  session_search: 'sessions',
  session_trace: 'sessions',
  list_session: 'sessions',
  list_workspace: 'sessions',
  cua: 'computer',
  stagehand_act: 'browser',
  stagehand_extract: 'browser',
  stagehand_navigate: 'browser',
  stagehand_observe: 'browser',
  stagehand_screenshot: 'browser',
  stagehand_tabs: 'browser',
  im_history: 'messages',
  im_members: 'messages',
  im_read: 'messages',
  im_read_file: 'messages',
  im_read_image: 'messages',
  im_reply: 'messages',
  im_send: 'messages',
  im_send_file: 'messages',
  skill: 'skills',
  present: 'deliverables',
  plugin_manager: 'plugins',
  plugin_market: 'plugins',
  cordis_define: 'plugins',
  cordis_run: 'plugins',
  cordis_stop: 'plugins',
  cordis_undefine: 'plugins',
  cordis_inspect: 'plugins',
  cordis_inspect_list: 'plugins',
  cordis_inspect_query: 'plugins',
  cordis_inspect_self: 'plugins',
  cordis_package_inspect: 'plugins',
  cordis_runtime_inspect: 'plugins',
  workflow: 'workflows',
  ralph: 'workflows',
}

/** Singular and plural labels for one activity. */
const ACTIVITY_LABELS: Readonly<Record<ToolActivity, { readonly one: string; readonly many: string }>> = {
  read: { one: 'read', many: 'reads' },
  search: { one: 'search', many: 'searches' },
  edit: { one: 'edit', many: 'edits' },
  commands: { one: 'command', many: 'commands' },
  web: { one: 'web call', many: 'web calls' },
  agents: { one: 'subagent', many: 'subagents' },
  plan: { one: 'plan update', many: 'plan updates' },
  questions: { one: 'question', many: 'questions' },
  tasks: { one: 'task', many: 'tasks' },
  sessions: { one: 'session read', many: 'session reads' },
  computer: { one: 'computer action', many: 'computer actions' },
  browser: { one: 'browser action', many: 'browser actions' },
  messages: { one: 'message', many: 'messages' },
  skills: { one: 'skill', many: 'skills' },
  deliverables: { one: 'deliverable', many: 'deliverables' },
  plugins: { one: 'plugin action', many: 'plugin actions' },
  workflows: { one: 'workflow', many: 'workflows' },
}

/**
 * The activity a tool belongs to.
 * @param toolName - wire tool name from a PTC dispatch event.
 * @returns its activity; undefined when the tool is outside the map.
 */
export function toolActivity(toolName: string): ToolActivity | undefined {
  if (Object.hasOwn(TOOL_ACTIVITIES, toolName)) return TOOL_ACTIVITIES[toolName]
  // Each subagent preset registers its own `subagent_<preset>` tool.
  if (toolName.startsWith('subagent_')) return 'agents'
  return undefined
}

/**
 * Merge one sub-call's activity into the shared value. A tool outside the map
 * or a different activity makes the program call mixed.
 * @param current - activity accumulated so far.
 * @param next - the sub-call's activity, or undefined for an unknown tool.
 * @returns the updated shared activity.
 */
export function mergeToolActivity(
  current: ToolActivity | 'mixed' | undefined,
  next: ToolActivity | undefined,
): ToolActivity | 'mixed' {
  if (current === 'mixed' || next === undefined) return 'mixed'
  if (current === undefined) return next
  return current === next ? current : 'mixed'
}

/**
 * Human count phrase for a shared activity.
 * @param activity - the shared activity.
 * @param count - number of sub-calls.
 * @returns a phrase such as `3 commands`.
 */
export function activitySummary(activity: ToolActivity, count: number): string {
  const label = ACTIVITY_LABELS[activity]
  return String(count) + ' ' + (count === 1 ? label.one : label.many)
}

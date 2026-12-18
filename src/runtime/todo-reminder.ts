/**
 * Complement the Host's Todo reminder when the PTC tool root hides `todo_write`.
 *
 * The Host reminder checks `ctx.tools.get('todo_write', agent)` before firing. The
 * PTC preset installs a tool root that exposes only `run_code` to that lookup, even
 * though programs can call `todo_write` as a binding. Its reminder projection is
 * still registered, so this observer can fill the missing reminder at the same
 * interval and let the model reconcile a stale checklist.
 *
 * @module dsh-native-tui/runtime/todo-reminder
 */

import type { Context } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage, type ContextFormed, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type { SessionProjectionsService } from '../ui/commands/services.js'
import { todoItems, type TodoEntry } from '../ui/todo-card.js'
import { readHealthyProjectionValue } from './projections.js'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'todo-reminder': { readonly kind: 'todo-reminder' } & ContextFormed
  }
}

/**
 * The unchanged-step interval shipped by the standard, ptc and cordis presets.
 * The Host keeps the value in its own tool configuration, where the fallback
 * cannot read it; the preset patches and this constant change together.
 */
export const TODO_REMINDER_INTERVAL_STEPS = 8

/** The Host reminder's model-facing preamble. */
const REMINDER_PREFIX = [
  '<system-reminder>',
  'An open task list has remained unchanged while the work continued. Reconcile it with actual progress before proceeding when the list is still useful. Invoke `todo_write` with `todos` set to the entire replacement array: move finished work to `completed` as soon as it finishes, mark work currently underway `in_progress`, and leave later work `pending`. Rebuild the array when its items no longer match the task. If tracking adds no value, clear the recorded list with `todos: []`. Keep this maintenance note out of the response to the user.',
  '',
  'Current todo list:',
].join('\n')
const REMINDER_SUFFIX = '</system-reminder>'

/** Host default (dsh-tool-todo): one complete model-visible reminder. */
export const MAX_REMINDER_CHARS = 16 * 1024

/** Host's omission marker when the full list does not fit the reminder budget. */
const TRUNCATION_NOTICE = '[todo items outside this excerpt omitted; rebuild or clear the list instead of guessing their contents]'

/** Lowest cap that still retains the fixed guidance and truncation marker. */
const MIN_REMINDER_CHARS = [REMINDER_PREFIX, TRUNCATION_NOTICE, REMINDER_SUFFIX].join('\n').length

/**
 * Render the Host's reminder text, including its bounded truncation order.
 *
 * A large todo list would otherwise be injected in full every eight steps. The
 * Host keeps the first unfinished item (the anchor), then adjacent items, and
 * replaces the rest with its omission marker once the character budget is full.
 * @param todos - unfinished snapshot, in written order.
 * @param maxChars - complete model-visible reminder ceiling.
 * @returns the reminder text.
 */
export function renderReminderText(todos: readonly TodoEntry[], maxChars = MAX_REMINDER_CHARS): string {
  const lines = todos.map((todo, index) => String(index + 1) + '. [' + todo.status + '] ' + JSON.stringify(todo.content))
  const complete = [REMINDER_PREFIX, ...lines, REMINDER_SUFFIX].join('\n')
  if (complete.length <= maxChars) return complete
  const firstUnfinished = todos.findIndex(todo => todo.status !== 'completed')
  if (firstUnfinished < 0) return complete.slice(0, Math.max(0, maxChars))
  const before = lines.slice(0, firstUnfinished)
  const [anchor, ...after] = lines.slice(firstUnfinished) as [string, ...string[]]
  const kept: string[] = []
  let chars = MIN_REMINDER_CHARS
  const take = (line: string, prepend = false): boolean => {
    const lineChars = ('\n' + line).length
    if (chars + lineChars > maxChars) return false
    if (prepend) kept.unshift(line)
    else kept.push(line)
    chars += lineChars
    return true
  }
  if (take(anchor)) {
    const adjacent = before.at(-1)
    if (adjacent !== undefined) {
      if (take(adjacent, true)) before.pop()
      else before.length = 0
    }
    for (const line of after) {
      if (!take(line)) break
    }
    for (const line of before.reverse()) {
      if (!take(line, true)) break
    }
  }
  return [REMINDER_PREFIX, ...kept, TRUNCATION_NOTICE, REMINDER_SUFFIX].join('\n')
}

/** Last accepted whole-list snapshot and the unchanged assistant messages after it. */
interface ReminderState {
  readonly todos: readonly TodoEntry[]
  steps: number
}

/** Read an unfinished list; null, invalid and fully completed snapshots do not remind. */
function unfinishedTodos(value: unknown): readonly TodoEntry[] | undefined {
  const todos = todoItems(value)
  if (todos === undefined || todos.length === 0 || todos.every(todo => todo.status === 'completed')) return undefined
  return todos
}

/** Whether the Host's reminder projection is registered for this Session. */
function remindersEnabled(projections: SessionProjectionsService, session: Session): boolean {
  try {
    const snapshot = projections.getProjections(session, ['todoReminder'])
    const meta = snapshot.meta?.todoReminder
    return meta !== undefined && meta.error !== true
  }
  catch { return false }
}

/** Whether the Host (or this fallback) already added a reminder to the step. */
function isReminderMessage(message: { readonly source?: unknown }): boolean {
  const source = message.source
  return source !== null && typeof source === 'object' && (source as { readonly kind?: unknown }).kind === 'todo-reminder'
}

/** Build the same snapshot-form reminder the Host's todo plugin injects. */
function reminderMessage(todos: readonly TodoEntry[]): UserMessage {
  const text = renderReminderText(todos)
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: {
      kind: 'todo-reminder',
      form: 'snapshot',
      sections: [{ name: 'todo-reminder', text }],
    },
  })
}

/**
 * Install the PTC Todo reminder fallback on a Host context.
 *
 * It stays inert when the Host reminder is disabled (its projection is absent)
 * or when the Host already appended a reminder to the step. The fallback only
 * fills the gap where the PTC tool root makes the Host's availability check fail.
 * @param ctx - Host context carrying the session projections and agent events.
 * @returns a disposer for the event subscriptions.
 */
export function installTodoReminderFallback(ctx: Context): () => void {
  const projections = ctx.get('sessionProjections') as SessionProjectionsService | undefined
  if (projections === undefined) return () => {}
  const states = new WeakMap<Session, ReminderState>()
  const stopEvents = ctx.on('session/event', (session, event) => {
    const type = event.type as string
    if (type === 'todo/write') {
      const todos = unfinishedTodos((event.data as { readonly todos?: unknown }).todos)
      if (todos === undefined) states.delete(session)
      else states.set(session, { todos, steps: 0 })
      return
    }
    const state = states.get(session)
    if (state === undefined) return
    if (event.type === 'assistant/message') state.steps += 1
    else if (event.type === 'user/message' && isReminderMessage(event.data)) state.steps = 0
  })
  const stopStep = ctx.on('agent/pre-step', async ({ agent, signal }, next): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision
    if (decision.messages.some(isReminderMessage)) return decision
    // Only fill the gap the PTC tool root creates. Where the Host can see
    // todo_write directly, its own reminder owns this step (and may already be
    // waiting upstream of this waterfall to add its message).
    const tools = ctx.get('tools') as { get(name: string, scope?: unknown): unknown } | undefined
    if (tools?.get('todo_write', agent) !== undefined) return decision
    if (!remindersEnabled(projections, agent.session)) return decision
    let state = states.get(agent.session)
    if (state === undefined) {
      const todos = unfinishedTodos(readHealthyProjectionValue(projections, agent.session, 'todos'))
      if (todos === undefined) return decision
      state = { todos, steps: 0 }
      states.set(agent.session, state)
    }
    if (state.steps < TODO_REMINDER_INTERVAL_STEPS) return decision
    return { ...decision, messages: [...decision.messages, reminderMessage(state.todos)] }
  })
  return () => { stopEvents(); stopStep() }
}

import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { installTodoReminderFallback, MAX_REMINDER_CHARS, renderReminderText, TODO_REMINDER_INTERVAL_STEPS } from '../src/runtime/todo-reminder.js'

type Handler = (...args: unknown[]) => unknown
interface ReminderMessage {
  readonly source: { readonly kind: string; readonly form?: string; readonly sections?: readonly { readonly name: string; readonly text: string }[] }
  readonly content: readonly { readonly type: string; readonly text?: string }[]
}
interface Decision { readonly kind: 'enter'; readonly messages: readonly ReminderMessage[] }

const unfinished = [
  { content: 'Inspect runtime and config wiring', status: 'in_progress' },
  { content: 'Ship the fix', status: 'pending' },
]
const done = [{ content: 'Inspect runtime and config wiring', status: 'completed' }]

function harness(options: { readonly reminder?: boolean; readonly initialTodos?: unknown; readonly directTodo?: boolean } = {}) {
  const handlers = new Map<string, Handler[]>()
  const session = { id: 's1' } as never
  let todos: unknown = options.initialTodos ?? null
  const projections = {
    getProjections: (_session: unknown, keys?: readonly string[]) => ({
      values: keys === undefined || keys.includes('todos') ? { todos } : {},
      meta: options.reminder === false ? {} : { todoReminder: { stateVersion: 1 } },
    }),
  }
  const ctx = {
    get: (name: string) => name === 'sessionProjections' ? projections
      : name === 'tools' && options.directTodo === true
        ? { get: (tool: string) => tool === 'todo_write' ? {} : undefined }
        : undefined,
    on: (name: string, handler: Handler) => {
      const list = handlers.get(name) ?? []
      list.push(handler)
      handlers.set(name, list)
      return () => { handlers.set(name, list.filter(entry => entry !== handler)) }
    },
  } as unknown as Context
  const dispose = installTodoReminderFallback(ctx)
  const emit = (name: string, ...args: unknown[]): void => {
    for (const handler of handlers.get(name) ?? []) void handler(...args)
  }
  const sessionEvent = (event: unknown): void => { emit('session/event', session, event) }
  const write = (value: unknown): void => {
    todos = value
    sessionEvent({ type: 'todo/write', data: { todos: value } })
  }
  const assistant = (): void => { sessionEvent({ type: 'assistant/message', data: {} }) }
  const preStep = async (next?: () => Promise<Decision>, signal = new AbortController().signal): Promise<Decision> => {
    const handler = handlers.get('agent/pre-step')?.[0]
    if (handler === undefined) throw new Error('pre-step listener is not installed')
    return await handler({ agent: { session }, signal }, next ?? (async () => ({ kind: 'enter', messages: [] }))) as Decision
  }
  return { dispose, write, assistant, preStep, sessionEvent }
}

describe('PTC Todo reminder fallback', () => {
  it('injects the Host reminder after the configured unchanged steps', async () => {
    const h = harness()
    h.write(unfinished)
    for (let index = 0; index < TODO_REMINDER_INTERVAL_STEPS - 1; index += 1) h.assistant()
    expect((await h.preStep()).messages).toEqual([])
    h.assistant()
    const decision = await h.preStep()
    expect(decision.kind).toBe('enter')
    expect(decision.messages).toHaveLength(1)
    const message = decision.messages[0]!
    expect(message.source.kind).toBe('todo-reminder')
    expect(message.source.form).toBe('snapshot')
    expect(message.source.sections?.[0]?.name).toBe('todo-reminder')
    expect(message.content[0]?.text).toContain('An open task list has remained unchanged')
    expect(message.content[0]?.text).toContain('1. [in_progress] "Inspect runtime and config wiring"')
    expect(message.content[0]?.text).toContain('2. [pending] "Ship the fix"')
    expect(message.content[0]?.text?.endsWith('</system-reminder>')).toBe(true)
  })

  it('does not duplicate a reminder the Host already added to the step', async () => {
    const h = harness()
    h.write(unfinished)
    for (let index = 0; index < TODO_REMINDER_INTERVAL_STEPS; index += 1) h.assistant()
    const hosted: Decision = { kind: 'enter', messages: [{ source: { kind: 'todo-reminder' }, content: [] }] }
    const decision = await h.preStep(async () => hosted)
    expect(decision).toBe(hosted)
    expect(decision.messages).toHaveLength(1)
  })

  it('leaves a directly visible todo_write to the Host reminder', async () => {
    const h = harness({ directTodo: true })
    h.write(unfinished)
    for (let index = 0; index < TODO_REMINDER_INTERVAL_STEPS; index += 1) h.assistant()
    expect((await h.preStep()).messages).toEqual([])
  })

  it('stays inert when the Host Todo reminder is disabled', async () => {
    const h = harness({ reminder: false })
    h.write(unfinished)
    for (let index = 0; index < TODO_REMINDER_INTERVAL_STEPS; index += 1) h.assistant()
    expect((await h.preStep()).messages).toEqual([])
  })

  it('resets on a new todo snapshot and stays silent after completion', async () => {
    const h = harness()
    h.write(unfinished)
    for (let index = 0; index < TODO_REMINDER_INTERVAL_STEPS - 1; index += 1) h.assistant()
    h.write(unfinished)
    h.assistant()
    expect((await h.preStep()).messages).toEqual([])
    for (let index = 1; index < TODO_REMINDER_INTERVAL_STEPS; index += 1) h.assistant()
    expect((await h.preStep()).messages).toHaveLength(1)
    h.write(done)
    for (let index = 0; index < TODO_REMINDER_INTERVAL_STEPS; index += 1) h.assistant()
    expect((await h.preStep()).messages).toEqual([])
  })

  it('initializes from the current todos projection for a resumed Session', async () => {
    const h = harness({ initialTodos: unfinished })
    expect((await h.preStep()).messages).toEqual([])
    for (let index = 0; index < TODO_REMINDER_INTERVAL_STEPS; index += 1) h.assistant()
    expect((await h.preStep()).messages).toHaveLength(1)
  })

  it('resets the count when a todo-reminder message is recorded', async () => {
    const h = harness()
    h.write(unfinished)
    for (let index = 0; index < TODO_REMINDER_INTERVAL_STEPS; index += 1) h.assistant()
    expect((await h.preStep()).messages).toHaveLength(1)
    h.sessionEvent({ type: 'user/message', data: { source: { kind: 'todo-reminder' } } })
    h.assistant()
    expect((await h.preStep()).messages).toEqual([])
  })

  it('does not add a reminder to an aborted step', async () => {
    const h = harness()
    h.write(unfinished)
    for (let index = 0; index < TODO_REMINDER_INTERVAL_STEPS; index += 1) h.assistant()
    const controller = new AbortController()
    controller.abort()
    expect((await h.preStep(undefined, controller.signal)).messages).toEqual([])
    expect((await h.preStep()).messages).toHaveLength(1)
  })

  it('bounds a huge todo list with the Host reminder truncation and keeps its anchor', () => {
    const todos = Array.from({ length: 4000 }, (_, index) => ({
      content: 'verbose todo item ' + String(index) + ' ' + 'x'.repeat(30),
      status: (index < 3000 ? 'completed' : index === 3000 ? 'in_progress' : 'pending') as 'completed' | 'in_progress' | 'pending',
    }))
    const text = renderReminderText(todos)
    expect(text.length).toBeLessThanOrEqual(MAX_REMINDER_CHARS)
    expect(text).toContain('3001. [in_progress]')
    expect(text).toContain('todo items outside this excerpt omitted')
    expect(text.endsWith('</system-reminder>')).toBe(true)
  })
})

import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { subscribeSessionEvents, type SessionEventsHost } from '../src/ui/session-events.js'
import type { TranscriptEntry } from '../src/ui/transcript.js'
import type { WaitRetry } from '../src/ui/waiting.js'
import type { TurnEndReason } from '@deepseek-ai/dsh-session/types'

/** What one subscribed app observed, in call order. */
interface Recorded {
  readonly statuses: number
  readonly todosSyncs: number
  readonly goalSyncs: number
  readonly todoValues: unknown[]
  readonly instantFrames: number
  readonly begins: number
  readonly retries: WaitRetry[]
  readonly ends: number
  readonly endings: TurnEndReason[]
  readonly entries: TranscriptEntry[]
  readonly notices: string[]
}

/** Wire the subscriber to a recording stub bus. */
function harness(projections?: unknown): { emit: (name: string, ...args: unknown[]) => void; seen: Recorded; dispose: () => void } {
  const handlers = new Map<string, Array<(...args: unknown[]) => void>>()
  const seen = { statuses: 0, todosSyncs: 0, goalSyncs: 0, todoValues: [] as unknown[], instantFrames: 0, begins: 0, retries: [] as WaitRetry[], ends: 0, endings: [] as TurnEndReason[], entries: [] as TranscriptEntry[], notices: [] as string[] }
  const host: SessionEventsHost = {
    host: {
      on: (name: string, handler: (...args: unknown[]) => void) => {
        const list = handlers.get(name) ?? []
        list.push(handler)
        handlers.set(name, list)
        return () => { handlers.set(name, list.filter(entry => entry !== handler)) }
      },
      get: (name: string) => name === 'sessionProjections' ? projections : undefined,
    } as unknown as Context,
    sessionId: () => 's1' as never,
    appendEntry: entry => { seen.entries.push(entry) },
    replaceEntries: update => { seen.entries.splice(0, seen.entries.length, ...update(seen.entries)) },
    notice: text => { seen.notices.push(text) },
    scheduleTranscript: () => {},
    scheduleTranscriptNow: () => { seen.instantFrames += 1 },
    renderStatus: () => { seen.statuses += 1 },
    syncTodo: (todos?: unknown) => { seen.todosSyncs += 1; seen.todoValues.push(todos) },
    syncGoal: () => { seen.goalSyncs += 1 },
    beginAttempt: () => {},
    endAttempt: () => {},
    nextLiveSeq: () => 1,
    attemptPosition: () => undefined,
    beginWait: () => { seen.begins += 1 },
    retryScheduled: retry => { seen.retries.push(retry) },
    endWait: reason => { seen.ends += 1; seen.endings.push(reason) },
  }
  const dispose = subscribeSessionEvents(host)
  return {
    seen, dispose,
    emit: (name, ...args) => { for (const handler of handlers.get(name) ?? []) handler(...args) },
  }
}

describe('session event execution reporting', () => {
  it('starts working on turn/start before any provider output', () => {
    const { emit, seen } = harness()
    emit('session/event', { id: 's1' }, { type: 'turn/start', seq: 1, data: { turn: 1 } })
    expect(seen.begins).toBe(1)
  })

  it.each(['text-delta', 'reasoning-delta', 'tool-call-delta'])('keeps working after %s even if the stream then stalls', type => {
    const { emit, seen } = harness()
    emit('agent/assistant-stream', { agent: { id: 's1' }, frame: { type: 'start', attemptId: 'a1', turn: 1, step: 1 } })
    emit('agent/assistant-stream', { agent: { id: 's1' }, frame: {
      type: 'chunk', attemptId: 'a1', time: 1_000, chunk: { type, index: 0, text: 'partial' },
    } })
    emit('agent/assistant-stream', { agent: { id: 's1' }, frame: { type: 'end', attemptId: 'a1' } })
    expect(seen.begins).toBe(1)
    expect(seen.ends).toBe(0)
    expect(seen.entries).toHaveLength(1)
  })

  it.each(['error', 'aborted', 'interrupted'])('ends working on a %s turn', kind => {
    const { emit, seen } = harness()
    emit('session/event', { id: 's1' }, { type: 'turn/end', seq: 1, data: { turn: 1, reason: { kind } } })
    expect(seen.ends).toBe(1)
  })
  it('reports a model wait from the attempt start frame', () => {
    const { emit, seen } = harness()
    emit('agent/assistant-stream', { agent: { id: 's1' }, frame: { type: 'start', attemptId: 'a1', turn: 1, step: 1 } })
    expect(seen.begins).toBe(1)
    expect(seen.entries).toHaveLength(0)
  })

  it('reports the retry policy that took over from the failed attempt', () => {
    const { emit, seen } = harness()
    emit('session/event', { id: 's1' }, {
      type: 'llm/retry',
      seq: 7,
      data: { retry: 2, maxRetries: 5, failure: { code: 'TRANSPORT' } },
    })
    expect(seen.retries).toEqual([{ retry: 2, maxRetries: 5, code: 'TRANSPORT' }])
    // The durable event still reaches the transcript, not just the wait row.
    expect(seen.entries.map(entry => entry.type === 'event' ? entry.event.type : entry.type)).toEqual(['llm/retry'])
  })

  it('falls back to an unnamed retry when the host states no policy', () => {
    const { emit, seen } = harness()
    emit('session/event', { id: 's1' }, { type: 'llm/retry', seq: 8, data: {} })
    expect(seen.retries).toEqual([{ retry: 0, maxRetries: 0, code: 'ERROR' }])
  })

  it('clears the wait when the turn settles', () => {
    const { emit, seen } = harness()
    emit('session/event', { id: 's1' }, { type: 'turn/end', seq: 9, data: { turn: 1, reason: { kind: 'completed' } } })
    expect(seen.ends).toBe(1)
    expect(seen.entries).toHaveLength(1)
    expect(seen.endings).toEqual([{ kind: 'completed' }])
  })

  it('forwards an error reason verbatim rather than marking the turn completed', () => {
    const { emit, seen } = harness()
    const reason = { kind: 'error', error: { code: 'TRANSPORT', message: 'connection lost' } }
    emit('session/event', { id: 's1' }, { type: 'turn/end', seq: 9, data: { turn: 1, reason } })
    expect(seen.endings).toEqual([reason])
    expect(seen.endings[0]).toBe(reason)
  })

  it('keeps working through messages and tool calls until turn/end', () => {
    const { emit, seen } = harness()
    emit('session/event', { id: 's1' }, {
      type: 'assistant/message',
      seq: 8,
      data: { turn: 1, step: 1, message: { content: [] } },
    })
    emit('session/event', { id: 's1' }, {
      type: 'tool/call',
      seq: 9,
      data: { turn: 1, step: 1, callId: 'c1', name: 'run', arguments: '{}' },
    })
    expect(seen.ends).toBe(0)
    emit('session/event', { id: 's1' }, { type: 'turn/end', seq: 10, data: { turn: 1, reason: { kind: 'completed' } } })
    expect(seen.ends).toBe(1)
  })

  it('reports a presented deliverable as a notice', () => {
    const { emit, seen } = harness()
    emit('session/event', { id: 's1' }, {
      type: 'deliverables/presented',
      seq: 6,
      data: { turn: 2, files: [{ path: 'report.md', description: 'summary' }] },
    })
    expect(seen.notices).toEqual(['Deliverables · 1 file(s)\n0. report.md — summary  (turn 2)'])
  })

  it('ignores events from another session', () => {
    const { emit, seen } = harness()
    emit('agent/assistant-stream', { agent: { id: 'other' }, frame: { type: 'start', attemptId: 'a1', turn: 1, step: 1 } })
    emit('session/event', { id: 'other' }, { type: 'turn/end', seq: 9, data: { turn: 1, reason: { kind: 'completed' } } })
    expect(seen.begins).toBe(0)
    expect(seen.ends).toBe(0)
  })

  it('re-reads the todo strip only when this session publishes todos', () => {
    type Listener = (session: { id: string }, changes: ReadonlyArray<{ key: string; val: unknown }>, seq: number) => void
    const listeners = new Set<Listener>()
    const projections = {
      onEventChanged: (listener: Listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      getProjections: () => ({ values: {} }),
    }
    const { seen } = harness(projections)
    const publish = (id: string, key: string): void => {
      for (const listener of listeners) listener({ id }, [{ key, val: null }], 1)
    }
    publish('s1', 'todos')
    expect(seen.todosSyncs).toBe(1)
    publish('s1', 'todos')
    publish('other', 'todos')
    expect(seen.todosSyncs).toBe(2)
    publish('s1', 'contextPressure')
    expect(seen.todosSyncs).toBe(2)
    expect(seen.statuses).toBe(1)
  })

  it('re-reads the todo strip at both turn boundaries', () => {
    const { emit, seen } = harness()
    emit('session/event', { id: 's1' }, { type: 'turn/start', seq: 1, data: { turn: 1 } })
    emit('session/event', { id: 's1' }, { type: 'turn/end', seq: 2, data: { turn: 1, reason: { kind: 'completed' } } })
    expect(seen.todosSyncs).toBe(2)
  })

  it('re-reads the goal strip on goal projection and activation changes', () => {
    type Listener = (session: { id: string }, changes: ReadonlyArray<{ key: string; val: unknown }>, seq: number) => void
    const listeners = new Set<Listener>()
    const projections = {
      onEventChanged: (listener: Listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      getProjections: () => ({ values: {} }),
    }
    const { emit, seen } = harness(projections)
    for (const listener of listeners) listener({ id: 's1' }, [{ key: 'goal', val: null }], 1)
    expect(seen.goalSyncs).toBe(1)
    for (const listener of listeners) listener({ id: 'other' }, [{ key: 'goal', val: null }], 1)
    expect(seen.goalSyncs).toBe(1)
    emit('goal/activation-changed', { sessionId: 'other' })
    expect(seen.goalSyncs).toBe(1)
    emit('goal/activation-changed', { sessionId: 's1' })
    expect(seen.goalSyncs).toBe(2)
    for (const listener of listeners) listener({ id: 's1' }, [{ key: 'contextPressure', val: null }], 2)
    expect(seen.goalSyncs).toBe(2)
  })

  it('pushes a todo write straight into the strip and paints it without the pacer', () => {
    const { emit, seen } = harness()
    const todos = [{ content: 'active', status: 'in_progress' }]
    emit('session/event', { id: 's1' }, { type: 'todo/write', seq: 5, data: { todos } })
    expect(seen.todoValues).toEqual([todos])
    expect(seen.instantFrames).toBe(1)
  })

  it('paints a todo call and its result ahead of the stream cadence', () => {
    const { emit, seen } = harness()
    emit('session/event', { id: 's1' }, { type: 'tool/call', seq: 3, data: { callId: 'c1', name: 'todo_write', arguments: '{}' } })
    expect(seen.instantFrames).toBe(1)
    emit('session/event', { id: 's1' }, { type: 'tool/result', seq: 4, data: { message: { source: { callId: 'c1' }, content: [] } } })
    expect(seen.instantFrames).toBe(2)
    // Another call's result must not add a frame.
    emit('session/event', { id: 's1' }, { type: 'tool/result', seq: 5, data: { message: { source: { callId: 'other' }, content: [] } } })
    expect(seen.instantFrames).toBe(2)
  })

  it('paints a program-dispatched todo write at both endpoints', () => {
    const { emit, seen } = harness()
    const start = { rootCallId: 'r1', parentCallId: 'r1', subCallId: 'r1:ptc:1', name: 'todo_write', arguments: { todos: [] } }
    emit('session/event', { id: 's1' }, { type: 'tool/ptc-dispatch-start', seq: 5, data: start })
    expect(seen.instantFrames).toBe(1)
    emit('session/event', { id: 's1' }, { type: 'tool/ptc-dispatch', seq: 6, data: { ...start, isError: false, content: [] } })
    expect(seen.instantFrames).toBe(2)
  })

  it('leaves other program sub-calls on the paced frame', () => {
    const { emit, seen } = harness()
    const call = { rootCallId: 'r1', parentCallId: 'r1', subCallId: 'r1:ptc:1', name: 'read', arguments: { file_path: 'a.ts' } }
    emit('session/event', { id: 's1' }, { type: 'tool/ptc-dispatch-start', seq: 5, data: call })
    emit('session/event', { id: 's1' }, { type: 'tool/ptc-dispatch', seq: 6, data: { ...call, isError: false, content: [] } })
    expect(seen.instantFrames).toBe(0)
  })
})

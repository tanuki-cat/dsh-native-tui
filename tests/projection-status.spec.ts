import { describe, expect, it, vi } from 'vitest'
import { readContextBreakdown, readContextMeter } from '../src/runtime/agent.js'
import { ContextModelBudgets, readContextInputs } from '../src/runtime/context-reading.js'
import { healthyProjectionValues, readHealthyProjectionValue } from '../src/runtime/projections.js'
import { subscribeSessionEvents, type SessionEventsHost } from '../src/ui/session-events.js'
import { commandFixture } from './rc1-command-fixture.js'

it('reads pressure and composition from the same scoped snapshot without asking the registry twice', () => {
  const values = { contextPressure: { contextWindow: 1000, projectedTokens: 100 }, contextBreakdown: { systemTokens: 10, toolsTokens: 20, messageTokens: 70 } }
  const projections = { getProjections: vi.fn(() => ({ values })) }
  const session = { snapshotEvents: () => [], requestHeader: () => undefined } as never
  const snapshot = projections.getProjections().values
  expect(readContextMeter(projections, session, 20, snapshot)).toMatchObject({ window: 1000, reading: { tokens: 100 } })
  expect(readContextBreakdown(projections, session, 100, snapshot)).toMatchObject({ systemTokens: 10, toolsTokens: 20, messageTokens: 70 })
  expect(projections.getProjections).toHaveBeenCalledTimes(1)
})

it('drops a stopped projection value while keeping healthy keys', () => {
  const values = {
    contextPressure: { contextWindow: 1000, projectedTokens: 100 },
    contextBreakdown: { systemTokens: 10, toolsTokens: 20, messageTokens: 70 },
    sessionStats: { turns: 2 },
    todos: [{ id: 'stale', content: 'should be hidden', status: 'pending' }],
  }
  const snapshot = {
    values,
    meta: {
      contextPressure: { error: true },
      contextBreakdown: { error: false },
      sessionStats: { error: false },
      todos: { error: true },
    },
    error: new Error('stopped unit'),
  }
  expect(healthyProjectionValues(snapshot)).toEqual({ contextBreakdown: values.contextBreakdown, sessionStats: values.sessionStats })
  const projections = { getProjections: vi.fn(() => snapshot) }
  const session = { snapshotEvents: () => [], requestHeader: () => undefined, requestContext: () => undefined }
  expect(readContextMeter(projections as never, session as never, 20)).toEqual({ window: undefined, reading: undefined })
  expect(readContextBreakdown(projections as never, session as never, 100)).toMatchObject({ systemTokens: 10, toolsTokens: 20, messageTokens: 70 })
  const host = { get: (name: string) => name === 'sessionProjections' ? projections : undefined }
  const inputs = readContextInputs(host as never, { session } as never, undefined, new ContextModelBudgets())
  expect(inputs.stats).toEqual(values.sessionStats)
  expect(inputs.meter).toEqual({ window: undefined, reading: undefined })
  expect(inputs.values).toEqual({ contextBreakdown: values.contextBreakdown, sessionStats: values.sessionStats })
})

it('reads fresh todo data and hides stopped or failed todo projections without crashing', () => {
  const session = { snapshotEvents: () => [], requestHeader: () => undefined } as never
  const healthy = { getProjections: vi.fn(() => ({ values: { todos: [{ id: 'fresh' }] } })) }
  expect(readHealthyProjectionValue(healthy, session, 'todos')).toEqual([{ id: 'fresh' }])
  const stopped = {
    values: { todos: [{ id: 'stale' }] },
    meta: { todos: { error: true } },
    error: new Error('todo failure'),
  }
  const stoppedReader = { getProjections: vi.fn(() => stopped) }
  expect(() => readHealthyProjectionValue(stoppedReader, session, 'todos')).not.toThrow()
  expect(readHealthyProjectionValue(stoppedReader, session, 'todos')).toBeUndefined()
  const throwing = { getProjections: vi.fn(() => { throw new Error('registry failure') }) }
  expect(readHealthyProjectionValue(throwing, session, 'todos')).toBeUndefined()
  expect(readHealthyProjectionValue(undefined, session, 'todos')).toBeUndefined()
})

describe('ContextModelBudgets refresh deadline', () => {
  it('clears its in-flight ticket after timeout and allows a retry', async () => {
    vi.useFakeTimers()
    try {
      const budgets = new ContextModelBudgets()
      let calls = 0
      const llm = {
        resolveModelInfo: (_provider: string, _model: string, signal?: AbortSignal) => {
          calls += 1
          if (calls === 1) {
            return new Promise<never>((_resolve, reject) => {
              signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
            })
          }
          return Promise.resolve({ context: { contextWindow: 12_345 }, defaultMaxTokens: 100 })
        },
      }
      const route = { provider: 'p', model: 'm' }
      const first = budgets.refresh(llm, route, true)
      await vi.advanceTimersByTimeAsync(15_000)
      await first
      expect(calls).toBe(1)
      await budgets.refresh(llm, route, true)
      expect(calls).toBe(2)
      expect(budgets.get(route)).toEqual({ window: 12_345, reserved: 100 })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('projection-driven status updates', () => {
  it('paints once for a relevant event batch and releases its subscriber on disposal', () => {
    const listeners = new Set<(session: { id: string }, changes: { key: string; val: unknown }[], seq: number) => void>()
    const projections = { onEventChanged: (listener: (session: { id: string }, changes: { key: string; val: unknown }[], seq: number) => void) => {
      listeners.add(listener); return () => { listeners.delete(listener) }
    } }
    const f = commandFixture({ sessionProjections: projections }), renderStatus = vi.fn()
    const wiring = { host: f.ctx.host, sessionId: () => 'session-1', renderStatus,
      appendEntry: vi.fn(), replaceEntries: vi.fn(), notice: vi.fn(), scheduleTranscript: vi.fn(),
      scheduleTranscriptNow: vi.fn(), syncTodo: vi.fn(), beginWait: vi.fn(), endWait: vi.fn(), retryScheduled: vi.fn(), beginAttempt: vi.fn(), endAttempt: vi.fn(), nextLiveSeq: () => 1, attemptPosition: () => undefined,
      syncGoal: vi.fn(),
    } as unknown as SessionEventsHost
    const dispose = subscribeSessionEvents(wiring)
    const emit = (id: string, keys: string[]) => { for (const listener of listeners) listener({ id }, keys.map(key => ({ key, val: null })), 1) }
    emit('other', ['sessionStats']); emit('session-1', ['todos'])
    expect(renderStatus).not.toHaveBeenCalled()
    emit('session-1', ['sessionStats', 'contextPressure', 'contextBreakdown'])
    expect(renderStatus).toHaveBeenCalledTimes(1)
    dispose(); expect(listeners.size).toBe(0); expect(f.listenerCount()).toBe(0)
    emit('session-1', ['sessionStats']); expect(renderStatus).toHaveBeenCalledTimes(1)
  })
})

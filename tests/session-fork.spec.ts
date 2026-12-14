import { describe, expect, it, vi } from 'vitest'
import type { Session } from '@deepseek-ai/dsh-session'
import { latestCompletedPrefixBoundary, nextForkTitle, type ForkBoundaryEvent } from '../src/runtime/session-fork.js'
import { forkHostSession, type HostSession } from '../src/runtime/agent.js'
import { forkCommand } from '../src/ui/commands/sessions.js'
import type { CommandContext } from '../src/ui/commands/context.js'
import type { Context } from '@deepseek-ai/cordis'

interface Notice { readonly tone: string; readonly text: string }

function context(services: Record<string, unknown> = {}, status: 'idle' | 'running' = 'idle'): {
  ctx: CommandContext
  notices: Notice[]
} {
  const notices: Notice[] = []
  const session = { id: 'session-1' } as unknown as Session
  const ctx = {
    host: { get: (name: string) => services[name] } as unknown as CommandContext['host'],
    active: { id: 'session-1', agent: { status, session } },
    signal: new AbortController().signal,
    notice: (tone: string, text: string) => { notices.push({ tone, text }) },
  } as unknown as CommandContext
  return { ctx, notices }
}

const child = (id = 'native-tui-child'): HostSession => ({
  id,
  agent: { session: { id } },
} as unknown as HostSession)

function switchTo() {
  const calls: Array<() => Promise<HostSession>> = []
  const switchTo = vi.fn(async (next: () => Promise<HostSession>) => { calls.push(next); await next() })
  return { switchTo, calls }
}

const fakeForkHost = (opened: HostSession) => vi.fn(async () => opened) as unknown as typeof forkHostSession

describe('fork helper functions', () => {
  it('finds the latest completed-turn prefix including following standalone events', () => {
    expect(latestCompletedPrefixBoundary([])).toBeUndefined()
    expect(latestCompletedPrefixBoundary([{ seq: 0, type: 'turn/start' }])).toBeUndefined()
    const events: ForkBoundaryEvent[] = [
      { seq: 0, type: 'turn/start' },
      { seq: 1, type: 'user/message', surfaceOp: 'append' },
      { seq: 2, type: 'turn/end' },
      { seq: 3, type: 'session/title' },
      { seq: 4, type: 'turn/start' },
      { seq: 5, type: 'turn/end' },
      { seq: 6, type: 'user/message', surfaceOp: 'append' },
    ]
    expect(latestCompletedPrefixBoundary(events)).toBe(5)
    expect(latestCompletedPrefixBoundary(events.slice(0, 4))).toBe(3)
    // A new inbox splice after the turn ended starts the next unit of work.
    expect(latestCompletedPrefixBoundary([
      { seq: 0, type: 'turn/end' },
      { seq: 1, type: 'agent/inbox/spliced' },
      { seq: 2, type: 'session/title' },
      { seq: 3, type: 'turn/start' },
    ])).toBe(0)
  })

  it('appends or increments a trailing fork number, including full-width parentheses', () => {
    expect(nextForkTitle('Release notes', new Set())).toBe('Release notes (1)')
    expect(nextForkTitle('Release notes (1)', new Set())).toBe('Release notes (2)')
    expect(nextForkTitle('笔记（1）', new Set())).toBe('笔记（2）')
    expect(nextForkTitle('notes(9)', new Set())).toBe('notes(10)')
    expect(nextForkTitle('Release notes', new Set(['Release notes (1)', 'Release notes (2)']))).toBe('Release notes (3)')
  })

  it('refuses a default fork before any completed turn', async () => {
    const source = { id: 'source', agent: { session: { readEvents: async () => [] } } } as unknown as HostSession
    await expect(forkHostSession({} as Context, source)).rejects.toThrow('has no completed turn to fork from')
  })

  it('copies the default completed prefix into a new owned child handle', async () => {
    const events: ForkBoundaryEvent[] = [
      { seq: 0, type: 'turn/start' },
      { seq: 1, type: 'user/message', surfaceOp: 'append' },
      { seq: 2, type: 'turn/end' },
      { seq: 3, type: 'session/title' },
      { seq: 4, type: 'turn/start' },
    ]
    const childData = { child: true }
    const childAgent = { id: 'native-tui-child' }
    const dispose = vi.fn(async () => {})
    const createFromData = vi.fn(async () => ({ agent: childAgent, dispose }))
    const fork = vi.fn(async () => childData)
    const ctx = { get: () => undefined, agents: { createFromData } } as unknown as Context
    const source = {
      id: 'source',
      agent: { session: { readEvents: async () => events, readonlyView: () => ({ fork }) } },
    } as unknown as HostSession
    const opened = await forkHostSession(ctx, source)
    const call = fork.mock.calls[0] as unknown as [string, { at: number; meta: Record<string, unknown> }]
    expect(call[0]).toMatch(/^native-tui-/)
    expect(call[1]).toEqual({ at: 3, meta: { parentSession: 'source' } })
    expect(createFromData).toHaveBeenCalledWith(childData, expect.objectContaining({ mode: 'create' }))
    expect(opened.id).toBe('native-tui-child')
    expect(opened.agent).toBe(childAgent)
  })
})

describe('/fork', () => {
  it('forks at the latest completed turn by default and switches to the owned child', async () => {
    const opened = child()
    const forkHost = fakeForkHost(opened)
    const { ctx, notices } = context()
    const sw = switchTo()
    await forkCommand(ctx, '', sw.switchTo, forkHost)
    expect(forkHost).toHaveBeenCalledWith(ctx.host, ctx.active, undefined)
    expect(sw.switchTo).toHaveBeenCalledOnce()
    expect(await sw.calls[0]!()).toBe(opened)
    expect(notices).toEqual([])
  })

  it('passes an explicit event seq after validating it', async () => {
    const forkHost = fakeForkHost(child())
    const { ctx } = context()
    await forkCommand(ctx, ' 42 ', switchTo().switchTo, forkHost)
    expect(forkHost).toHaveBeenCalledWith(ctx.host, ctx.active, 42)
    const invalid = context()
    const notCalled = fakeForkHost(child())
    await forkCommand(invalid.ctx, '-1', switchTo().switchTo, notCalled)
    expect(notCalled).not.toHaveBeenCalled()
    expect(invalid.notices).toEqual([{ tone: 'warning', text: 'Usage: /fork [event-seq] (omit it to branch from the latest completed turn)' }])
    const unsafe = context()
    await forkCommand(unsafe.ctx, '99999999999999999999', switchTo().switchTo, notCalled)
    expect(unsafe.notices[0]?.tone).toBe('warning')
    expect(notCalled).not.toHaveBeenCalled()
  })

  it('refuses while a turn is running before creating a fork', async () => {
    const forkHost = fakeForkHost(child())
    const { ctx, notices } = context({}, 'running')
    await forkCommand(ctx, '', switchTo().switchTo, forkHost)
    expect(forkHost).not.toHaveBeenCalled()
    expect(notices).toEqual([{ tone: 'warning', text: 'Wait for the running turn to finish before /fork, or run /cancel first.' }])
  })

  it('reports a fork failure without switching', async () => {
    const forkHost = vi.fn(async () => { throw new Error('session has no completed turn to fork from') }) as unknown as typeof forkHostSession
    const { ctx, notices } = context()
    const sw = switchTo()
    await forkCommand(ctx, '', sw.switchTo, forkHost)
    expect(notices).toEqual([{ tone: 'error', text: 'Could not fork session: session has no completed turn to fork from' }])
    expect(sw.switchTo).not.toHaveBeenCalled()
  })

  it('increments the inherited title while skipping titles already in use', async () => {
    const rename = vi.fn(() => ({ title: 'Release notes (2)' }))
    const sessionProjections = {
      getProjections: () => ({ values: { title: 'Release notes' } }),
      getProjectionsFromCache: (header: { id: string }) => ({
        values: { title: header.id === 'other' ? 'Release notes (1)' : undefined },
      }),
    }
    const sessionPersistence = { list: async () => [{ header: { id: 'session-1' } }, { header: { id: 'other' } }] }
    const { ctx, notices } = context({ sessionProjections, sessionPersistence, sessionTitle: { rename } })
    const opened = child()
    await forkCommand(ctx, '', switchTo().switchTo, fakeForkHost(opened))
    expect(rename).toHaveBeenCalledWith(opened.agent.session, 'Release notes (2)')
    expect(notices).toEqual([])
  })

  it('keeps the fork when the title rename fails and reports the warning', async () => {
    const sessionProjections = { getProjections: () => ({ values: { title: 'Release notes' } }) }
    const { ctx, notices } = context({
      sessionProjections,
      sessionTitle: { rename: () => { throw new Error('title is too long') } },
    })
    await forkCommand(ctx, '', switchTo().switchTo, fakeForkHost(child()))
    expect(notices).toEqual([{ tone: 'warning', text: 'Forked session, but the title could not be updated: title is too long' }])
  })
})

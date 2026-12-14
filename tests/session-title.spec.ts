import { describe, expect, it, vi } from 'vitest'
import type { Session } from '@deepseek-ai/dsh-session'
import type { SessionHeader } from '@deepseek-ai/dsh-session/types'
import { readCachedSessionTitle, readSessionTitle, type CachedProjectionReader, type ProjectionReader } from '../src/runtime/projections.js'
import type { CommandContext } from '../src/ui/commands/context.js'
import { statusCommand } from '../src/ui/commands/session.js'
import { renameCommand, sessionsCommand } from '../src/ui/commands/sessions.js'

const session = { id: 'session-1' } as unknown as Session
const header = { id: 'session-1', createdAt: 1, version: 4, isSeeded: false } as unknown as SessionHeader

describe('session title projections', () => {
  it('reads a healthy live title', () => {
    const reader: ProjectionReader = { getProjections: vi.fn(() => ({ values: { title: 'Fix login flow' } })) }
    expect(readSessionTitle(reader, session)).toBe('Fix login flow')
    expect(reader.getProjections).toHaveBeenCalledWith(session, ['title'])
  })

  it('omits a stopped title unit and tolerates a throwing reader', () => {
    const stopped: ProjectionReader = {
      getProjections: () => ({ values: { title: 'stale' }, meta: { title: { error: true } }, error: new Error('boom') }),
    }
    expect(readSessionTitle(stopped, session)).toBeUndefined()
    const broken: ProjectionReader = { getProjections: () => { throw new Error('registry down') } }
    expect(readSessionTitle(broken, session)).toBeUndefined()
    expect(readSessionTitle(undefined, session)).toBeUndefined()
  })

  it('reads a cached title with lower-format acceptance and drops stale rows', () => {
    const getProjectionsFromCache = vi.fn((_header: SessionHeader, _keys: readonly string[] | undefined, _options: unknown) => ({
      values: { title: 'Imported chat' },
    }))
    const reader: CachedProjectionReader = { getProjections: () => ({ values: {} }), getProjectionsFromCache }
    expect(readCachedSessionTitle(reader, header)).toBe('Imported chat')
    expect(getProjectionsFromCache).toHaveBeenCalledWith(header, ['title'], { acceptLowerFormatVersion: true })
    const failed: CachedProjectionReader = {
      getProjections: () => ({ values: {} }),
      getProjectionsFromCache: () => ({ values: { title: 'stale' }, meta: { title: { error: true } } }),
    }
    expect(readCachedSessionTitle(failed, header)).toBeUndefined()
    const unavailable: CachedProjectionReader = {
      getProjections: () => ({ values: {} }),
      getProjectionsFromCache: () => undefined,
    }
    expect(readCachedSessionTitle(unavailable, header)).toBeUndefined()
    expect(readCachedSessionTitle(undefined, header)).toBeUndefined()
  })
})

function commandContext(services: Record<string, unknown> = {}): CommandContext & { notices: Array<{ tone: string; text: string }>; renderStatus: ReturnType<typeof vi.fn> } {
  const notices: Array<{ tone: string; text: string }> = []
  const renderStatus = vi.fn()
  const active = {
    id: 'session-1',
    agent: { status: 'idle', options: {}, session: { id: 'session-1', header: { cwd: '/work', createdAt: 1 }, snapshotEvents: () => [] } },
  }
  return {
    notices, renderStatus,
    host: { get: (name: string) => services[name] } as unknown as CommandContext['host'],
    config: { cwd: '/work', title: 'TUI' } as unknown as CommandContext['config'],
    palette: { dim: (s: string) => s, bold: (s: string) => s, accent: (s: string) => s } as unknown as CommandContext['palette'],
    tui: {} as unknown as CommandContext['tui'],
    active: active as unknown as CommandContext['active'],
    signal: AbortSignal.abort(),
    notice: (tone: string, text: string) => { notices.push({ tone, text }) },
    modelSelection: { current: undefined },
  } as unknown as CommandContext & { notices: Array<{ tone: string; text: string }>; renderStatus: ReturnType<typeof vi.fn> }
}

describe('/rename', () => {
  it('calls the Host title service, reports the accepted title, and repaints', async () => {
    const rename = vi.fn((_session: Session, _title: string) => ({ title: 'Release 0.3 notes' }))
    const ctx = commandContext({ sessionTitle: { rename } })
    await renameCommand(ctx, '  Release 0.3 notes  ')
    expect(rename).toHaveBeenCalledWith(ctx.active.agent.session, 'Release 0.3 notes')
    expect(ctx.notices).toEqual([{ tone: 'info', text: 'Session renamed to: Release 0.3 notes' }])
    expect(ctx.renderStatus).toHaveBeenCalledOnce()
  })

  it('requires a title and reports an unavailable service or rejection', async () => {
    const empty = commandContext()
    await renameCommand(empty, '   ')
    expect(empty.notices[0]).toEqual({ tone: 'warning', text: 'Usage: /rename <title>' })
    const missing = commandContext()
    await renameCommand(missing, 'Name')
    expect(missing.notices[0]).toEqual({ tone: 'warning', text: 'Session titles are unavailable in this profile.' })
    const rejected = commandContext({ sessionTitle: { rename: () => { throw new Error('title must contain visible characters') } } })
    await renameCommand(rejected, '\u001b[31m')
    expect(rejected.notices[0]).toEqual({ tone: 'error', text: 'Could not rename session: title must contain visible characters' })
    expect(rejected.renderStatus).not.toHaveBeenCalled()
  })
})

describe('session title display', () => {
  it('shows a cached title in /sessions and prefers the live title for the active row', async () => {
    const notices: Array<{ tone: string; text: string }> = []
    const liveHeader = headerWithId()
    const ctx = {
      host: { get: (name: string) => name === 'sessionPersistence'
        ? { list: async () => [{ header: { id: 'native-tui-old', cwd: '/old', createdAt: 10, version: 4, isSeeded: false } }, { header: liveHeader }] }
        : name === 'sessionProjections'
          ? {
            getProjections: () => ({ values: { title: 'Live title' } }),
            getProjectionsFromCache: (row: SessionHeader) => ({ values: { title: row.id === 'native-tui-old' ? 'Old title' : 'Cached live' } }),
          }
          : undefined },
      active: { id: 'native-tui-live', agent: { session } },
      signal: AbortSignal.abort(),
      notice: (tone: string, text: string) => { notices.push({ tone, text }) },
    } as unknown as CommandContext
    await sessionsCommand(ctx)
    expect(notices[0]?.text).toContain('Old title')
    expect(notices[0]?.text).toContain('Live title')
    expect(notices[0]?.text).not.toContain('Cached live')
  })

  it('adds the title to /status only when one exists', () => {
    const notices: Array<{ tone: string; text: string }> = []
    const base = commandContext({
      workingDirectory: { get: () => '/work' },
      sessionProjections: { getProjections: () => ({ values: { title: 'Review branch' } }) },
    })
    const ctx = { ...base, notice: (tone: string, text: string) => { notices.push({ tone, text }) } } as unknown as CommandContext
    statusCommand(ctx)
    expect(notices[0]?.text).toContain('Title: Review branch')
    const untitled = { ...ctx, host: { get: (name: string) => name === 'workingDirectory' ? { get: () => '/work' } : undefined } } as unknown as CommandContext
    notices.length = 0
    statusCommand(untitled)
    expect(notices[0]?.text).not.toContain('Title:')
  })
})

function headerWithId(): SessionHeader {
  return { id: 'native-tui-live', createdAt: 20, cwd: '/work', version: 4, isSeeded: false } as unknown as SessionHeader
}

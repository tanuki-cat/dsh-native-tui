import { describe, expect, it, vi } from 'vitest'
import { presetCommand } from '../src/ui/commands/workspace-files.js'
import { showChoice } from '../src/ui/dialogs.js'
import { createPalette } from '../src/ui/theme.js'
import type { CommandContext } from '../src/ui/commands/context.js'

vi.mock('../src/ui/dialogs.js', () => ({ showChoice: vi.fn(), showImagePreview: vi.fn(), showMarkdownPreview: vi.fn() }))

const rows = [
  { id: 'standard', name: 'Standard', description: 'Coding' },
  { id: 'chat', name: 'Chat', description: 'Chat' },
  { id: 'ptc', name: 'PTC', description: 'Programmatic' },
]

function harness(options: { selectable?: boolean; projection?: 'missing' | 'error' | 'meta-error'; selectError?: Error } = {}) {
  const notices: string[] = []
  const remember = vi.fn()
  const renderStatus = vi.fn()
  const update = vi.fn(async () => {})
  const select = vi.fn(async (_agent: unknown, id: string) => {
    if (options.selectError !== undefined) throw options.selectError
    return id
  })
  const agent = { ctx: { id: 'agent' }, session: { id: 'session' } }
  const host = {
    get: (name: string) => {
      if (name === 'agentPresets') return { list: async () => rows, composedPreset: () => 'ptc', select }
      if (name === 'sessionProjections') {
        if (options.projection === 'missing') return undefined
        if (options.projection === 'error') return { getProjections: () => { throw new Error('projection unavailable') } }
        if (options.projection === 'meta-error') return { getProjections: () => ({ values: { agentPresetSelectable: true }, meta: { agentPresetSelectable: { error: true } } }) }
        return { getProjections: (_session: unknown, keys: string[]) => ({ values: keys.includes('agentPresetSelectable') && options.selectable !== undefined ? { agentPresetSelectable: options.selectable } : {} }) }
      }
      if (name === 'settings') return {
        describe: () => [{ ns: 'agent-preset-registry', revision: 7 }],
        update,
      }
      return undefined
    },
  }
  const ctx = {
    host, active: { id: 'session', agent }, palette: createPalette('plain'), tui: {},
    signal: new AbortController().signal,
    notice: (_tone: string, text: string) => { notices.push(text) },
    renderStatus,
  } as unknown as CommandContext
  return { ctx, notices, remember, renderStatus, select, update }
}

describe('preset command', () => {
  it('marks a switchable session and updates both the current session and next default', async () => {
    vi.mocked(showChoice).mockReset().mockResolvedValueOnce('chat')
    const h = harness({ selectable: true })
    await presetCommand(h.ctx, '', () => 'ptc', h.remember)
    const call = vi.mocked(showChoice).mock.calls[0]!
    expect(call[2]).toContain('current session switchable')
    expect(call[4]).toBe('Enter applies if the current session can still switch; otherwise it becomes the default for next /new · Esc cancels')
    expect(h.remember.mock.calls.every(args => args[0] === 'chat')).toBe(true)
    expect(h.select).toHaveBeenCalledWith(h.ctx.active.agent, 'chat')
    expect(h.update).toHaveBeenCalledWith('agent-preset-registry', { selectedDefault: 'chat' }, 7)
    expect(h.notices.join('\n')).toContain('Default preset saved: chat')
    expect(h.renderStatus).toHaveBeenCalledOnce()
  })

  it('marks a locked session while retaining the next /new default when selection is rejected', async () => {
    vi.mocked(showChoice).mockReset().mockResolvedValueOnce('chat')
    const h = harness({ selectable: false, selectError: new Error('agent-preset/locked') })
    await presetCommand(h.ctx, '', () => 'ptc', h.remember)
    const call = vi.mocked(showChoice).mock.calls[0]!
    expect(call[2]).toContain('current session locked; applies to next /new')
    expect(h.remember.mock.calls.map(args => args[0])).toEqual(['chat'])
    expect(h.notices.join('\n')).toContain('Current session cannot switch preset: agent-preset/locked')
    expect(h.notices.join('\n')).toContain('next /new will use chat')
    expect(h.update).toHaveBeenCalledWith('agent-preset-registry', { selectedDefault: 'chat' }, 7)
    expect(h.notices.join('\n')).toContain('Default preset saved: chat')
    expect(h.renderStatus).not.toHaveBeenCalled()
  })

  it.each(['missing', 'error', 'meta-error'] as const)('falls back to the Host rejection when the selectable projection is %s', async projection => {
    vi.mocked(showChoice).mockReset().mockResolvedValueOnce('chat')
    const h = harness({ projection, selectError: new Error('agent-preset/locked') })
    await presetCommand(h.ctx, '', () => 'ptc', h.remember)
    const call = vi.mocked(showChoice).mock.calls[0]!
    expect(call[2]).toBe('Agent preset (current: ptc)')
    expect(h.notices.join('\n')).toContain('Current session cannot switch preset: agent-preset/locked')
    expect(h.update).toHaveBeenCalledWith('agent-preset-registry', { selectedDefault: 'chat' }, 7)
  })

  it('applies an explicit preset name without opening the picker', async () => {
    vi.mocked(showChoice).mockReset()
    const h = harness()
    await presetCommand(h.ctx, 'chat', () => 'ptc', h.remember)
    expect(showChoice).not.toHaveBeenCalled()
    expect(h.remember).toHaveBeenCalledWith('chat')
    expect(h.notices.join('\n')).toContain('Agent preset for current session: chat')
  })
})

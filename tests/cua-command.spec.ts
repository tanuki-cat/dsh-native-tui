import { describe, expect, it, vi } from 'vitest'
import type { CommandContext } from '../src/ui/commands/context.js'
import { cuaCommand } from '../src/ui/commands/cua.js'
import type { CuaAccessService, CuaApplicationState, CuaSystemPermissionState } from '../src/ui/commands/services.js'

const macStatus: CuaSystemPermissionState = {
  platform: 'darwin', accessibility: true, screenRecording: false,
  helper: { name: 'DSH Computer Use' }, launchApplication: { name: 'DSH Computer Use' },
}
const apps: CuaApplicationState = {
  allowedApps: [{ id: 'app-1', name: 'Editor' }],
  blockedApps: [{ id: 'app-2', name: 'Terminal' }],
  persistentAvailable: true,
}

function harness(access?: Partial<CuaAccessService>) {
  const notices: Array<{ tone: string; text: string }> = []
  const ctx = {
    host: { get: (name: string) => name === 'cuaAccess' ? access : undefined },
    isCurrent: () => true,
    notice: (tone: string, text: string) => { notices.push({ tone, text }) },
  } as unknown as CommandContext
  return { ctx, notices }
}

function service(overrides: Partial<CuaAccessService> = {}): CuaAccessService {
  return {
    systemStatus: vi.fn(async () => macStatus),
    requestPermission: vi.fn(async () => ({ ...macStatus, accessibility: true })),
    openSettings: vi.fn(async () => undefined),
    applications: vi.fn(async () => apps),
    revoke: vi.fn(async () => undefined),
    retryApproval: vi.fn(async () => undefined),
    ...overrides,
  }
}

describe('/cua', () => {
  it('reports a disabled Computer Use service', async () => {
    const h = harness()
    await cuaCommand(h.ctx, '')
    expect(h.notices[0]).toEqual({ tone: 'warning', text: 'Computer Use is disabled in this profile. Enable ui-cua.enabled in the profile patch to use it.' })
  })

  it('shows macOS permissions, saved applications, and hints', async () => {
    const h = harness(service())
    await cuaCommand(h.ctx, 'status')
    const text = h.notices[0]?.text ?? ''
    expect(h.notices[0]?.tone).toBe('info')
    expect(text).toContain('macOS · Accessibility allowed · Screen Recording not allowed')
    expect(text).toContain('Helper: DSH Computer Use')
    expect(text).toContain('1. Editor · always allow')
    expect(text).toContain('2. Terminal · always deny')
    expect(text).toContain('Persistent decisions: available')
    expect(text).toContain('/cua permission')
    expect(text).toContain('/cua reset <index>')
  })

  it('shows Windows status without macOS permission hints', async () => {
    const windows: CuaSystemPermissionState = { platform: 'windows', sessionLocked: false, captureAvailable: true, elevated: false }
    const h = harness(service({ systemStatus: async () => windows, applications: async () => ({ allowedApps: [], blockedApps: [], persistentAvailable: false }) }))
    await cuaCommand(h.ctx, '')
    const text = h.notices[0]?.text ?? ''
    expect(text).toContain('Windows · desktop unlocked · capture available · not elevated')
    expect(text).toContain('Saved applications: none')
    expect(text).toContain('Persistent decisions: session-only')
    expect(text).not.toContain('/cua permission')
  })

  it('keeps saved applications visible when the system status check fails', async () => {
    const h = harness(service({ systemStatus: async () => { throw new Error('helper missing') } }))
    await cuaCommand(h.ctx, '')
    expect(h.notices[0]?.tone).toBe('warning')
    expect(h.notices[0]?.text).toContain('System permissions unavailable: helper missing')
    expect(h.notices[0]?.text).toContain('Editor · always allow')
  })

  it('requests system permissions and opens settings with normalized permission ids', async () => {
    const s = service()
    const h = harness(s)
    await cuaCommand(h.ctx, 'permission screen-recording')
    expect(s.requestPermission).toHaveBeenCalledWith('screenRecording', expect.any(String))
    expect(h.notices[0]?.text).toContain('Requested Screen Recording permission.')
    await cuaCommand(h.ctx, 'settings accessibility')
    expect(s.openSettings).toHaveBeenCalledWith('accessibility', expect.any(String))
    expect(h.notices[1]).toEqual({ tone: 'info', text: 'Opened System Settings for Accessibility.' })
    await cuaCommand(h.ctx, 'permission camera')
    expect(h.notices[2]).toEqual({ tone: 'warning', text: 'Usage: /cua permission <accessibility|screen-recording>' })
  })

  it('reports permission failures without losing the command', async () => {
    const s = service({ requestPermission: async () => { throw new Error('guide failed') } })
    const h = harness(s)
    await cuaCommand(h.ctx, 'permission accessibility')
    expect(h.notices[0]).toEqual({ tone: 'error', text: 'Could not request permission: guide failed' })
  })

  it('resets saved allow and deny decisions by displayed index', async () => {
    const s = service()
    const h = harness(s)
    await cuaCommand(h.ctx, 'reset 1')
    expect(s.revoke).toHaveBeenCalledWith('app-1')
    expect(h.notices[0]).toEqual({ tone: 'info', text: 'Cleared saved Computer Use decision for Editor. Future requests will ask again.' })
    await cuaCommand(h.ctx, 'reset 2')
    expect(s.retryApproval).toHaveBeenCalledWith('app-2')
    expect(h.notices[1]?.text).toContain('Terminal')
    await cuaCommand(h.ctx, 'reset 9')
    expect(h.notices[2]).toEqual({ tone: 'warning', text: 'No saved Computer Use application at index 9.' })
    await cuaCommand(h.ctx, 'reset nope')
    expect(h.notices[3]).toEqual({ tone: 'warning', text: 'Usage: /cua reset <index>' })
  })

  it('reports reset failures and unknown subcommands', async () => {
    const h = harness(service({ revoke: async () => { throw new Error('storage denied') } }))
    await cuaCommand(h.ctx, 'reset 1')
    expect(h.notices[0]).toEqual({ tone: 'error', text: 'Could not reset Computer Use decision: storage denied' })
    await cuaCommand(h.ctx, 'unknown')
    expect(h.notices[1]?.text).toContain('Usage: /cua')
  })
})

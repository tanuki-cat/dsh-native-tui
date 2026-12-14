import { beforeEach, describe, expect, it, vi } from 'vitest'
import { deepSeekClientMetadata, deepSeekLoginCommand } from '../src/ui/commands/deepseek-login.js'
import type { CommandContext } from '../src/ui/commands/context.js'
import type { DeepSeekAccountService, DeepSeekAccountStateLike } from '../src/ui/commands/services.js'
import { createPalette } from '../src/ui/theme.js'
import { showChoice } from '../src/ui/dialogs.js'

vi.mock('../src/ui/dialogs.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/ui/dialogs.js')>()
  return { ...actual, showChoice: vi.fn() }
})

const metadata = { version: '0.3.0-rc.2', locale: 'zh-CN', timezoneOffsetSeconds: 28800 }
const waiting = { id: 'attempt-1', phase: 'waiting-browser' as const, authorizeUrl: 'https://platform.example/dsh/authorize?state=abc' }
const succeeded: DeepSeekAccountStateLike = { status: 'credential-stored', attempt: { id: 'attempt-1', phase: 'succeeded' } }

function setup(services: Record<string, unknown>) {
  const controller = new AbortController()
  const notices: Array<{ tone: string; text: string }> = []
  const ctx = {
    host: { get: (name: string) => services[name] },
    tui: {},
    palette: createPalette('plain'),
    signal: controller.signal,
    isCurrent: () => true,
    notice: (tone: string, text: string) => { notices.push({ tone, text }) },
  } as unknown as CommandContext
  return { ctx, notices, controller }
}

function successAccount(overrides: Partial<DeepSeekAccountService> = {}) {
  let state: DeepSeekAccountStateLike = { status: 'signed-out', attempt: null }
  const getState = vi.fn(async () => state)
  const startSignIn = vi.fn(async () => { state = { status: 'signed-out', attempt: waiting }; return state })
  const cancelSignIn = vi.fn(async () => ({ status: 'signed-out' as const, attempt: null }))
  const signOut = vi.fn(async () => ({ status: 'signed-out' as const, attempt: null }))
  const getProfile = vi.fn(async () => ({ status: 'ready' as const, value: { name: 'Test User', contact: 't***@example.test' } }))
  const account: DeepSeekAccountService = { getState, startSignIn, cancelSignIn, signOut, getProfile, ...overrides }
  const wait = vi.fn(async () => { state = succeeded })
  const openUrl = vi.fn(() => true)
  return { account, getState, startSignIn, cancelSignIn, signOut, getProfile, wait, openUrl, setState: (next: DeepSeekAccountStateLike) => { state = next } }
}

beforeEach(() => { vi.mocked(showChoice).mockReset() })

describe('deepSeekLoginCommand', () => {
  it('reports a missing account service, missing webserver, and webserver origin failures', async () => {
    const missing = setup({})
    await deepSeekLoginCommand(missing.ctx, { metadata })
    expect(missing.notices[0]).toEqual({ tone: 'warning', text: 'DeepSeek account service is unavailable in this profile.' })

    const account = successAccount()
    const noServer = setup({ deepseekAccount: account.account })
    await deepSeekLoginCommand(noServer.ctx, { metadata })
    expect(noServer.notices[0]?.text).toContain('requires the Host web server')
    expect(account.startSignIn).not.toHaveBeenCalled()

    const broken = setup({ deepseekAccount: account.account, webServer: { getOrigin: () => { throw new Error('not bound') } } })
    await deepSeekLoginCommand(broken.ctx, { metadata })
    expect(broken.notices[0]).toEqual({ tone: 'error', text: 'Could not determine the DeepSeek sign-in callback origin: not bound' })
  })

  it('starts browser sign-in, shows the URL, opens the browser, and reports the signed-in profile', async () => {
    const a = successAccount()
    const h = setup({ deepseekAccount: a.account, webServer: { getOrigin: () => 'http://127.0.0.1:43210' } })
    await deepSeekLoginCommand(h.ctx, { metadata, wait: a.wait, openUrl: a.openUrl, pollIntervalMs: 25 })
    expect(a.startSignIn).toHaveBeenCalledWith(metadata, 'http://127.0.0.1:43210', 'web')
    expect(a.wait).toHaveBeenCalledWith(25, h.ctx.signal)
    expect(a.openUrl).toHaveBeenCalledWith(waiting.authorizeUrl)
    const text = h.notices.map(n => n.text).join('\n')
    expect(text).toContain('DeepSeek sign-in · waiting-browser')
    expect(text).toContain(waiting.authorizeUrl)
    expect(text).toContain('Signed in to DeepSeek account · Test User · t***@example.test.')
    expect(text).toContain('/model')
    expect(a.getProfile).toHaveBeenCalledWith(metadata)
  })

  it('reuses an active attempt without starting another', async () => {
    const a = successAccount()
    a.setState({ status: 'signed-out', attempt: waiting })
    const h = setup({ deepseekAccount: a.account, webServer: { getOrigin: () => 'http://127.0.0.1:1' } })
    await deepSeekLoginCommand(h.ctx, { metadata, wait: a.wait, openUrl: a.openUrl })
    expect(a.startSignIn).not.toHaveBeenCalled()
    expect(a.openUrl).toHaveBeenCalledWith(waiting.authorizeUrl)
    expect(h.notices.at(-1)?.text).toContain('Signed in to DeepSeek account')
  })

  it('reports failed and expired attempts with safe codes', async () => {
    const failed = successAccount()
    failed.wait.mockImplementation(async () => { failed.setState({ status: 'signed-out', attempt: { id: 'attempt-1', phase: 'failed', errorCode: 'network' } }) })
    const h1 = setup({ deepseekAccount: failed.account, webServer: { getOrigin: () => 'http://127.0.0.1:1' } })
    await deepSeekLoginCommand(h1.ctx, { metadata, wait: failed.wait, openUrl: failed.openUrl })
    expect(h1.notices.at(-1)).toEqual({ tone: 'error', text: 'DeepSeek sign-in failed (network).' })

    const expired = successAccount()
    expired.wait.mockImplementation(async () => { expired.setState({ status: 'signed-out', attempt: { id: 'attempt-1', phase: 'expired' } }) })
    const h2 = setup({ deepseekAccount: expired.account, webServer: { getOrigin: () => 'http://127.0.0.1:1' } })
    await deepSeekLoginCommand(h2.ctx, { metadata, wait: expired.wait, openUrl: expired.openUrl })
    expect(h2.notices.at(-1)).toEqual({ tone: 'error', text: 'DeepSeek sign-in expired. Start it again with /login.' })
  })

  it('cancels the Host attempt on Escape and reports timeout with cancellation', async () => {
    const a = successAccount()
    const h = setup({ deepseekAccount: a.account, webServer: { getOrigin: () => 'http://127.0.0.1:1' } })
    await deepSeekLoginCommand(h.ctx, {
      metadata,
      openUrl: a.openUrl,
      wait: async () => { h.controller.abort() },
    })
    expect(a.cancelSignIn).toHaveBeenCalledWith('attempt-1')
    expect(h.notices.at(-1)).toEqual({ tone: 'info', text: 'DeepSeek sign-in cancelled.' })

    const timed = successAccount()
    const now = vi.fn().mockReturnValueOnce(0).mockReturnValue(5000)
    const h2 = setup({ deepseekAccount: timed.account, webServer: { getOrigin: () => 'http://127.0.0.1:1' } })
    await deepSeekLoginCommand(h2.ctx, { metadata, now, timeoutMs: 1000, wait: timed.wait, openUrl: timed.openUrl })
    expect(timed.cancelSignIn).toHaveBeenCalledWith('attempt-1')
    expect(h2.notices.at(-1)).toEqual({ tone: 'error', text: 'DeepSeek sign-in timed out. Start it again with /login.' })
  })

  it('confirms account sign-out, cancels safely, and notes running tasks', async () => {
    const a = successAccount({ hasRunningAccountTasks: () => true })
    a.setState(succeeded)
    const h = setup({ deepseekAccount: a.account })
    vi.mocked(showChoice).mockResolvedValueOnce('cancel')
    await deepSeekLoginCommand(h.ctx, { metadata })
    expect(a.signOut).not.toHaveBeenCalled()
    expect(h.notices).toHaveLength(0)

    vi.mocked(showChoice).mockResolvedValueOnce('signout')
    await deepSeekLoginCommand(h.ctx, { metadata })
    expect(a.signOut).toHaveBeenCalledWith(metadata)
    expect(h.notices.at(-1)).toEqual({ tone: 'info', text: 'Signed out of DeepSeek account.' })
    const args = vi.mocked(showChoice).mock.calls.at(-1)
    const title = args?.[2]
    const items = args?.[3] as ReadonlyArray<{ value: string; description?: string }> | undefined
    expect(title).toBe('Sign out of DeepSeek account?')
    expect(items?.find(item => item.value === 'signout')?.description).toContain('Running account turns will be stopped.')
    expect(items?.find(item => item.value === 'signout')?.description).toContain('Test User')
  })

  it('reports state read failures and supplies client metadata', async () => {
    const broken: DeepSeekAccountService = {
      getState: async () => { throw new Error('storage unavailable') },
      startSignIn: async () => ({ status: 'signed-out', attempt: null }),
      cancelSignIn: async () => ({ status: 'signed-out', attempt: null }),
      signOut: async () => ({ status: 'signed-out', attempt: null }),
    }
    const h = setup({ deepseekAccount: broken })
    await deepSeekLoginCommand(h.ctx, { metadata })
    expect(h.notices[0]).toEqual({ tone: 'error', text: 'Could not read DeepSeek account state: storage unavailable' })
    const meta = deepSeekClientMetadata()
    expect(meta.version).toBeTruthy()
    expect(meta.locale.length).toBeGreaterThan(0)
    expect(Number.isInteger(meta.timezoneOffsetSeconds)).toBe(true)
  })
})

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { pluginChangeSuffix, withPluginProgress } from '../src/ui/commands/plugin-result.js'
import { pluginsCommand } from '../src/ui/commands/plugins.js'
import type { PluginChangeResult, PluginManagerService } from '../src/ui/commands/services.js'
import { commandFixture } from './rc1-command-fixture.js'
import { showChoice } from '../src/ui/dialogs.js'
vi.mock('../src/ui/dialogs.js', () => ({ showChoice: vi.fn() }))
const applied: PluginChangeResult = { changed: true, application: 'applied', stage: 'install', target: 'example' }
const blocked: PluginChangeResult = {
  ...applied, changed: false, application: 'failed', pendingBuilds: ['@fixture/native'],
  error: { code: 'operation-error', diagnostic: 'Build script blocked' },
  packageResult: { kind: 'build-blocked', exitCode: 1, output: 'ERR_PNPM_IGNORED_BUILDS', logPath: '/tmp/build.log', truncated: false },
}
beforeEach(() => { vi.resetAllMocks() })
describe('plugin operation diagnostics', () => {
  it('preserves the original failure, stage, exit status, output and full log location', () => {
    const text = pluginChangeSuffix({ ...applied, application: 'failed', error: { code: 'package-failed', diagnostic: 'fetch\nfailed' } as never,
      packageResult: { exitCode: 1, output: '\x1b[31mUPSTREAM_ERROR\x1b[0m', logPath: '/tmp/install.log', truncated: true, timedOut: true } })
    expect(text).toContain('stage: install'); expect(text).toContain('fetch\nfailed')
    expect(text).toContain('UPSTREAM_ERROR'); expect(text).not.toContain('\x1b')
    expect(text).toContain('Full log: /tmp/install.log'); expect(text).toContain('timed out'); expect(text).toContain('truncated')
  })
  it('streams only this request and removes all observers after settlement', async () => {
    const f = commandFixture(), cancelInstall = vi.fn()
    await withPluginProgress(f.ctx, { cancelInstall } as unknown as PluginManagerService, async requestId => {
      f.emit('plugin-manager/install-log', { requestId: 'unrelated', text: 'UNRELATED' })
      f.emit('plugin-manager/install-log', { requestId, text: 'OWN_LOG' })
      f.emit('plugin-manager/install-state', { requestId, phase: 'applying' })
      return applied
    })
    expect(f.text()).toContain('OWN_LOG'); expect(f.text()).not.toContain('UNRELATED')
    expect(f.text()).toContain('applying'); expect(f.listenerCount()).toBe(0)
    f.abort.abort(); expect(cancelInstall).not.toHaveBeenCalled()
  })
  it('releases observers when the operation rejects', async () => {
    const f = commandFixture()
    await expect(withPluginProgress(f.ctx, {} as PluginManagerService, async () => { throw new Error('failure') })).rejects.toThrow('failure')
    expect(f.listenerCount()).toBe(0)
  })
  it('requests cancellation for the matching installation and waits for its outcome', async () => {
    const f = commandFixture(), cancelInstall = vi.fn(async () => ({ status: 'cancelled' }))
    let id: string | undefined
    await withPluginProgress(f.ctx, { cancelInstall } as unknown as PluginManagerService, async requestId => {
      id = requestId; f.abort.abort(); return applied
    })
    expect(cancelInstall).toHaveBeenCalledWith(id); expect(f.listenerCount()).toBe(0)
  })
})
function managerOf() {
  return { listVersions: vi.fn(async () => ({ status: 'listed', installed: '1.0.0', registry: 'https://registry.npmjs.org/', attempts: [], omitted: 0,
    versions: [{ version: '1.1.0', tags: ['latest'], prerelease: false, bundle: true }] })),
    updateBundle: vi.fn<PluginManagerService['updateBundle']>(async () => ({ from: '1.0.0', to: '1.1.0', step: 'install', result: applied })),
    cancelInstall: vi.fn(async () => ({ status: 'not-running' })),
  }
}
describe('explicit registry bundle updates', () => {
  it('lists versions without installing anything', async () => {
    const manager = managerOf(), f = commandFixture({ pluginManager: manager })
    await pluginsCommand(f.ctx, 'versions example')
    expect(f.text()).toContain('1.1.0'); expect(manager.updateBundle).not.toHaveBeenCalled()
  })
  it('passes the selected exact version and answering registry after confirmation', async () => {
    vi.mocked(showChoice).mockResolvedValue('yes')
    const manager = managerOf(), f = commandFixture({ pluginManager: manager })
    await pluginsCommand(f.ctx, 'update example 1.1.0')
    expect(manager.updateBundle).toHaveBeenCalledWith('example', '1.1.0', { registry: 'https://registry.npmjs.org/', requestId: expect.any(String) })
    expect(f.listenerCount()).toBe(0)
  })
  it('does not interpret an arbitrary tag or an unlisted version as an update', async () => {
    const manager = managerOf(), f = commandFixture({ pluginManager: manager })
    await pluginsCommand(f.ctx, 'update example latest')
    expect(manager.updateBundle).not.toHaveBeenCalled(); expect(f.text()).toContain('compatible version returned')
  })
  it('does not update after cancellation', async () => {
    vi.mocked(showChoice).mockResolvedValue('no')
    const manager = managerOf(), f = commandFixture({ pluginManager: manager })
    await pluginsCommand(f.ctx, 'update example 1.1.0')
    expect(manager.updateBundle).not.toHaveBeenCalled()
  })
  it('preserves the Host refusal for link and tarball installations', async () => {
    const manager = managerOf(), f = commandFixture({ pluginManager: manager })
    manager.listVersions.mockResolvedValue({ status: 'refused', problem: 'not-updatable', reason: 'not a registry dependency' } as never)
    await pluginsCommand(f.ctx, 'update example')
    expect(f.text()).toContain('not-updatable'); expect(manager.updateBundle).not.toHaveBeenCalled()
  })
  it('reports a failed update and a separately observed failed restoration', async () => {
    vi.mocked(showChoice).mockResolvedValue('yes')
    const manager = managerOf(), f = commandFixture({ pluginManager: manager })
    manager.updateBundle.mockResolvedValue({ from: '1.0.0', to: '1.1.0', step: 'install', result: { ...applied, application: 'failed', error: { code: 'network', diagnostic: 'target failed' } },
      restore: { ...applied, application: 'failed', error: { code: 'network', diagnostic: 'restore failed' } } } as never)
    await pluginsCommand(f.ctx, 'update example 1.1.0')
    expect(f.text()).toContain('target failed'); expect(f.text()).toContain('restore failed')
    expect(f.notices.filter(row => row.tone === 'error')).toHaveLength(2)
  })

  it('retries a blocked registry update for the same version after explicit script approval', async () => {
    vi.mocked(showChoice).mockResolvedValueOnce('yes').mockResolvedValueOnce('yes')
    const manager = managerOf(), f = commandFixture({ pluginManager: manager })
    manager.updateBundle.mockResolvedValueOnce({ from: '1.0.0', to: '1.1.0', step: 'install', result: blocked, restore: applied })

    await pluginsCommand(f.ctx, 'update example 1.1.0')

    const registry = 'https://registry.npmjs.org/'
    expect(manager.updateBundle).toHaveBeenNthCalledWith(1, 'example', '1.1.0', { registry, requestId: expect.any(String) })
    expect(manager.updateBundle).toHaveBeenNthCalledWith(2, 'example', '1.1.0', {
      registry, requestId: expect.any(String), approvedBuilds: ['@fixture/native'],
    })
    expect(manager.updateBundle.mock.calls[1]?.[2]?.requestId).not.toBe(manager.updateBundle.mock.calls[0]?.[2]?.requestId)
    expect(showChoice).toHaveBeenLastCalledWith(f.ctx.tui, f.ctx.palette, 'Allow the build script for @fixture/native?',
      expect.arrayContaining([expect.objectContaining({ value: 'no', label: 'Cancel update' })]), expect.any(String), f.ctx.signal)
    expect(f.text()).toContain('Restore 1.0.0 · applied')
    expect(f.text()).toContain('Update 1.0.0 → 1.1.0 · step install · applied')
    expect(f.listenerCount()).toBe(0)
  })

  it('does not retry when the user declines the script', async () => {
    vi.mocked(showChoice).mockResolvedValueOnce('yes').mockResolvedValueOnce('no')
    const manager = managerOf(), f = commandFixture({ pluginManager: manager })
    manager.updateBundle.mockResolvedValueOnce({ from: '1.0.0', to: '1.1.0', step: 'install', result: blocked, restore: applied })

    await pluginsCommand(f.ctx, 'update example 1.1.0')

    expect(showChoice).toHaveBeenCalledTimes(2)
    expect(manager.updateBundle).toHaveBeenCalledTimes(1)
  })

  it('does not offer script approval when restoring the old version failed', async () => {
    vi.mocked(showChoice).mockResolvedValueOnce('yes')
    const manager = managerOf(), f = commandFixture({ pluginManager: manager })
    manager.updateBundle.mockResolvedValueOnce({ from: '1.0.0', to: '1.1.0', step: 'install', result: blocked,
      restore: { ...applied, application: 'failed', error: { code: 'operation-error', diagnostic: 'Restore failed' } } })

    await pluginsCommand(f.ctx, 'update example 1.1.0')

    expect(showChoice).toHaveBeenCalledTimes(1)
    expect(manager.updateBundle).toHaveBeenCalledTimes(1)
    expect(f.text()).toContain('Restore failed')
  })
})
describe('explicit git bundle updates', () => {
  it('passes the target version and full-commit spec after confirmation', async () => {
    vi.mocked(showChoice).mockResolvedValue('yes')
    const manager = {
      listBundles: vi.fn(async () => [{ name: 'example', version: '1.0.0', update: 'git', source: 'git+ssh://example/repo#old' }]),
      updateBundle: vi.fn(async () => ({ from: '1.0.0', to: '2.0.0', step: 'install', result: applied })),
      cancelInstall: vi.fn(async () => ({ status: 'not-running' })),
    }
    const spec = 'git+ssh://example/repo#0123456789abcdef0123456789abcdef01234567'
    const f = commandFixture({ pluginManager: manager })
    await pluginsCommand(f.ctx, 'update example 2.0.0 ' + spec)
    expect(manager.updateBundle).toHaveBeenCalledWith('example', '2.0.0', { spec, requestId: expect.any(String) })
    expect(f.text()).toContain('1.0.0')
  })
  it('explains the git update shape instead of listing registry versions', async () => {
    const manager = {
      listBundles: vi.fn(async () => [{ name: 'example', version: '1.0.0', update: 'git', source: 'git+ssh://example/repo#old' }]),
      listVersions: vi.fn(),
      updateBundle: vi.fn(),
      cancelInstall: vi.fn(),
    }
    const f = commandFixture({ pluginManager: manager })
    await pluginsCommand(f.ctx, 'versions example')
    expect(manager.listVersions).not.toHaveBeenCalled()
    expect(f.text()).toContain('/plugins update example <version> <git-spec>')
  })

  it('retries a Git update with its original pinned spec and separately approved scripts', async () => {
    vi.mocked(showChoice).mockResolvedValueOnce('yes').mockResolvedValueOnce('yes').mockResolvedValueOnce('yes')
    const manager = {
      ...managerOf(),
      listBundles: vi.fn(async () => [{ name: 'example', version: '1.0.0', update: 'git' }]),
    }
    manager.updateBundle.mockResolvedValueOnce({ from: '1.0.0', to: '1.1.0', step: 'install',
      result: { ...blocked, pendingBuilds: ['@fixture/native', '@fixture/prepare'] }, restore: applied })
    const spec = 'git+ssh://example/repo#0123456789abcdef0123456789abcdef01234567'
    const f = commandFixture({ pluginManager: manager })

    await pluginsCommand(f.ctx, 'update example 1.1.0 ' + spec)

    expect(showChoice).toHaveBeenCalledTimes(3)
    expect(manager.updateBundle).toHaveBeenNthCalledWith(2, 'example', '1.1.0', {
      spec, requestId: expect.any(String), approvedBuilds: ['@fixture/native', '@fixture/prepare'],
    })
  })
})

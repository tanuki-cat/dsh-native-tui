import { describe, expect, it, vi } from 'vitest'
import { HELP_LINES } from '../src/ui/commands/catalog.js'
import type { CommandContext } from '../src/ui/commands/context.js'
import { mcpCommand } from '../src/ui/commands/mcp.js'
import type { McpOAuthAttemptView } from '../src/ui/commands/services.js'
import { providerCommand } from '../src/ui/commands/provider.js'
import { agentsCommand, jobsCommand } from '../src/ui/commands/runtime-status.js'
import { statusCommand } from '../src/ui/commands/session.js'
import { sessionsCommand } from '../src/ui/commands/sessions.js'
import { formatLocalTimestamp } from '../src/ui/format-time.js'
import { settingsCommand } from '../src/ui/commands/settings.js'
import { workspacesCommand } from '../src/ui/commands/workspace.js'
import { scheduleCommand } from '../src/ui/commands/schedule.js'
import { pluginsCommand } from '../src/ui/commands/plugins.js'
import { showChoice } from '../src/ui/dialogs.js'

vi.mock('../src/ui/dialogs.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/ui/dialogs.js')>()
  return { ...actual, showChoice: vi.fn(actual.showChoice) }
})

/** One recorded notice. */
interface Notice {
  readonly tone: string
  readonly text: string
}

/**
 * A command context with no Host services unless a case supplies them.
 * The handlers under test here only reach for services they are told about, so
 * an empty registry exercises their refusal paths.
 */
function contextOf(services: Record<string, unknown> = {}): CommandContext & { notices: Notice[] } {
  const notices: Notice[] = []
  const host = {
    get: (name: string) => services[name],
    on: () => () => undefined,
    commands: { list: () => [] },
  }
  return {
    notices,
    host: host as unknown as CommandContext['host'],
    config: { cwd: '/tmp', title: 't', theme: 'auto', fullscreen: false } as unknown as CommandContext['config'],
    palette: {
      dim: (s: string) => s,
      bold: (s: string) => s,
      accent: (s: string) => s,
      brand: (s: string) => s,
      success: (s: string) => s,
      warning: (s: string) => s,
      error: (s: string) => s,
    } as unknown as CommandContext['palette'],
    tui: {} as unknown as CommandContext['tui'],
    active: { id: 'session-1', agent: { session: { header: { cwd: '/tmp' }, snapshotEvents: () => [] } } } as unknown as CommandContext['active'],
    signal: new AbortController().signal,
    notice: (tone, text) => { notices.push({ tone, text }) },
    renderStatus: () => undefined,
    attachments: { pending: [], clear: () => undefined },
    runCommand: async () => undefined,
    openTuiSettings: async () => undefined,
    showHostSettings: () => undefined,
    modelSelection: { current: undefined },
    setContextWindow: () => undefined,
    readContext: () => ({ metrics: { turns: 0, steps: 0, totalTokens: 0, promptTokens: 0, outputTokens: 0 }, breakdown: undefined }),
    stageSkillInvocation: () => undefined,
    persistSelection: async () => undefined,
  }
}

/** Every notice the handler produced, joined. */
function allText(ctx: { notices: Notice[] }): string {
  return ctx.notices.map(notice => notice.text).join('\n')
}

describe('command handler refusals', () => {
  it('reports the missing settings service once, with no other output', async () => {
    const ctx = contextOf()
    await settingsCommand(ctx, 'host')
    expect(ctx.notices).toHaveLength(1)
    expect(ctx.notices[0]?.text).toBe('The settings service is unavailable in this profile.')
  })

  it('reports the missing LLM catalog for /provider', async () => {
    const ctx = contextOf({ settings: { describe: () => [] } })
    await providerCommand(ctx, 'list')
    expect(allText(ctx)).toContain('The LLM catalog service is unavailable.')
  })

  it('reports the missing MCP manager namespace', async () => {
    const ctx = contextOf({ settings: { describe: () => [] } })
    await mcpCommand(ctx, 'list')
    expect(allText(ctx)).toContain('The MCP manager is unavailable')
  })

  it('reports the missing background-jobs service', () => {
    const ctx = contextOf()
    jobsCommand(ctx, '')
    expect(allText(ctx)).toContain('The background-jobs service is unavailable.')
  })

  it('reports the missing schedule service', async () => {
    const ctx = contextOf()
    await scheduleCommand(ctx, '')
    expect(allText(ctx)).toContain('The schedule service is unavailable.')
  })

  it('reports the missing workspace registry', async () => {
    const ctx = contextOf()
    await workspacesCommand(ctx, '', async () => undefined, () => undefined)
    expect(allText(ctx)).toContain('The workspace registry is unavailable.')
  })
})

describe('command handler argument paths', () => {
  const settings = {
    describe: () => [{ ns: 'mcp-manager', value: { servers: {} }, schema: {}, revision: 1 }],
    update: async () => undefined,
    mutate: async () => undefined,
  }

  it('prints the /mcp remove usage when the name is unknown', async () => {
    const ctx = contextOf({ settings })
    await mcpCommand(ctx, 'remove ghost')
    expect(allText(ctx)).toContain('No configured MCP server "ghost".')
  })

  it('prints the /mcp usage for an unknown subcommand', async () => {
    const ctx = contextOf({ settings })
    await mcpCommand(ctx, 'nonsense')
    expect(allText(ctx)).toContain('Usage: /mcp [add | list | reload [name] | probe <name> | remove <name> | auth <name> | signout <name>]')
  })

  it('restarts every configured MCP server through /mcp reload', async () => {
    const restarted: string[] = []
    const ctx = contextOf({
      settings: {
        describe: () => [{ ns: 'mcp-manager', value: { servers: { idea: {}, demo: {} } }, schema: {}, revision: 1 }],
        update: async () => undefined,
        mutate: async () => undefined,
      },
      mcpManager: {
        list: () => [
          { name: 'idea', configured: true, status: { state: 'connected' } },
          { name: 'demo', configured: true, status: { state: 'connected' } },
        ],
        restart: async (name: string) => { restarted.push(name) },
        probe: async () => ({ ok: true }),
      },
    })
    await mcpCommand(ctx, 'reload')
    expect(restarted).toEqual(['idea', 'demo'])
    expect(allText(ctx)).toContain('MCP server idea restarted: connected')
    expect(allText(ctx)).toContain('MCP server demo restarted: connected')
  })

  it('reports a failed restart state', async () => {
    const ctx = contextOf({
      settings: {
        describe: () => [{ ns: 'mcp-manager', value: { servers: { idea: {} } }, schema: {}, revision: 1 }],
        update: async () => undefined,
        mutate: async () => undefined,
      },
      mcpManager: {
        list: () => [{ name: 'idea', configured: true, status: { state: 'failed', lastError: 'connection refused' } }],
        restart: async () => undefined,
        probe: async () => ({ ok: false }),
      },
    })
    await mcpCommand(ctx, 'reload idea')
    expect(allText(ctx)).toContain('MCP server idea restarted: failed · connection refused')
  })

  it('refuses to reload an unconfigured MCP server', async () => {
    const ctx = contextOf({
      settings,
      mcpManager: { list: () => [{ name: 'idea', configured: true, status: { state: 'connected' } }], restart: async () => undefined, probe: async () => ({ ok: true }) },
    })
    await mcpCommand(ctx, 'reload ghost')
    expect(allText(ctx)).toContain('No configured MCP server "ghost".')
  })

  it('refuses to reload when the MCP manager is absent', async () => {
    const ctx = contextOf({
      settings: {
        describe: () => [{ ns: 'mcp-manager', value: { servers: { idea: {} } }, schema: {}, revision: 1 }],
        update: async () => undefined,
        mutate: async () => undefined,
      },
    })
    await mcpCommand(ctx, 'reload idea')
    expect(allText(ctx)).toContain('core MCP manager is unavailable')
  })

  it('lists an empty core MCP registry', async () => {
    const ctx = contextOf({
      settings,
      mcpManager: { list: () => [], restart: async () => undefined, probe: async () => ({ ok: true }) },
    })
    await mcpCommand(ctx, '')
    expect(allText(ctx)).toContain('No MCP servers configured. Use /mcp add.')
  })

  it('lists core-manager status and probes on request', async () => {
    const restarted: string[] = []
    const ctx = contextOf({
      settings: {
        describe: () => [{ ns: 'mcp-manager', value: { servers: { idea: { transport: 'stdio', command: 'npx', args: [] } } }, schema: {}, revision: 1 }],
        update: async () => undefined,
        mutate: async () => undefined,
      },
      mcpManager: {
        list: () => [{ name: 'idea', configured: true, status: { state: 'connected', toolCount: 3 } }],
        restart: async (name: string) => { restarted.push(name) },
        probe: async () => ({ ok: true, serverInfo: { name: 'idea', version: '1' }, toolNames: ['a', 'b'], truncated: false, durationMs: 5 }),
      },
    })
    await mcpCommand(ctx, 'list')
    expect(allText(ctx)).toContain('connected · 3 tools')
    await mcpCommand(ctx, 'probe idea')
    expect(allText(ctx)).toContain('MCP probe idea ok')
    await mcpCommand(ctx, 'reload idea')
    expect(restarted).toEqual(['idea'])
    expect(allText(ctx)).toContain('MCP server idea restarted: connected')
  })

  it('marks git-updatable bundles in the bundle list', async () => {
    const ctx = contextOf({
      pluginManager: {
        listBundles: async () => [{ name: 'git-bundle', version: '1.0.0', enabled: true, installed: true, update: 'git' }],
      },
    })
    await pluginsCommand(ctx, '')
    expect(allText(ctx)).toContain('(git update)')
  })

  it('explains how to update a git bundle instead of listing registry versions', async () => {
    const ctx = contextOf({
      pluginManager: {
        listBundles: async () => [{ name: 'git-bundle', version: '1.0.0', enabled: true, installed: true, update: 'git' }],
        listVersions: async () => ({ status: 'refused', problem: 'not-updatable', reason: 'not a registry package' }),
      },
    })
    await pluginsCommand(ctx, 'versions git-bundle')
    expect(allText(ctx)).toContain('Git spec')
    expect(allText(ctx)).toContain('/plugins update git-bundle <version> <git-spec>')
  })

  it('prints the /schedule add usage for a bad duration', async () => {
    const ctx = contextOf({
      schedule: {
        list: async () => [],
        create: async () => ({ id: 'x', scheduledAt: '' }),
        delete: async () => ({}),
      },
    })
    await scheduleCommand(ctx, 'add zero title')
    expect(allText(ctx)).toContain('Usage: /schedule add <seconds> <title>')
  })

  it('prints the /schedule delete usage when the id is missing', async () => {
    const ctx = contextOf({
      schedule: {
        list: async () => [],
        create: async () => ({ id: 'x', scheduledAt: '' }),
        delete: async () => ({}),
      },
    })
    await scheduleCommand(ctx, 'delete')
    expect(allText(ctx)).toContain('Usage: /schedule delete <id>')
  })

  it('reports an empty reminder list', async () => {
    const ctx = contextOf({ schedule: { list: async () => ({ items: [], shown: 0, total: 0, offset: 0, limit: 20 }) } })
    await scheduleCommand(ctx, '')
    expect(allText(ctx)).toContain('No matching tasks.')
  })

  it('lists background jobs through the service', () => {
    const ctx = contextOf({ jobs: { list: () => [], kill: () => 'requested' } })
    jobsCommand(ctx, '')
    expect(allText(ctx)).toContain('No background jobs for this session.')
  })

  it('prints the /jobs kill usage for an empty id', () => {
    const ctx = contextOf({ jobs: { list: () => [], kill: () => 'requested' } })
    jobsCommand(ctx, 'kill ')
    expect(allText(ctx)).toContain('Usage: /jobs kill <job-id>')
  })
})

describe('workspace archive-all', () => {
  const workspace = (sessionIds: readonly string[]) => ({ id: 'ws', path: '/tmp', title: 't', sessionIds })

  it('archives every unarchived session after confirmation', async () => {
    const archiveAllSessions = vi.fn(async () => ['a', 'b'])
    const ctx = contextOf({
      workspaceRegistry: {
        list: () => [],
        resolveByPath: async () => workspace(['a', 'b', 'c']),
        get: () => undefined,
        archivedSessionIds: ['c'],
        archiveAllSessions,
      },
    })
    vi.mocked(showChoice).mockResolvedValueOnce('yes')
    await workspacesCommand(ctx, 'archive-all', async () => undefined, () => undefined)
    expect(archiveAllSessions).toHaveBeenCalledWith('ws')
    expect(allText(ctx)).toContain('Archived 2 session(s): a, b')
  })

  it('refuses while the active session belongs to the workspace', async () => {
    const archiveAllSessions = vi.fn(async () => [])
    const ctx = contextOf({
      workspaceRegistry: {
        list: () => [],
        resolveByPath: async () => workspace(['session-1', 'a']),
        get: () => undefined,
        archivedSessionIds: [],
        archiveAllSessions,
      },
    })
    await workspacesCommand(ctx, 'archive-all', async () => undefined, () => undefined)
    expect(archiveAllSessions).not.toHaveBeenCalled()
    expect(allText(ctx)).toContain('Refusing to archive all sessions')
  })

  it('lists active sessions when the Host refuses the write', async () => {
    const failure = Object.assign(new Error('active sessions'), {
      name: 'WorkspaceActiveSessionsError',
      sessions: [{ sessionId: 'a' }, { sessionId: 'b' }],
    })
    const archiveAllSessions = vi.fn(async () => { throw failure })
    const ctx = contextOf({
      workspaceRegistry: {
        list: () => [],
        resolveByPath: async () => workspace(['a', 'b']),
        get: () => undefined,
        archivedSessionIds: [],
        archiveAllSessions,
      },
    })
    vi.mocked(showChoice).mockResolvedValueOnce('yes')
    await workspacesCommand(ctx, 'archive-all', async () => undefined, () => undefined)
    expect(allText(ctx)).toContain('Nothing archived; active sessions: a, b')
  })
})

describe('MCP authorization', () => {
  const settings = {
    describe: () => [{
      ns: 'mcp-manager', value: { servers: { demo: { oauth: { credentialKey: 'mcp-client/demo' } } } },
    }],
  }
  const status = { state: 'waiting-authorization', reason: 'missing' }

  it('displays connection state and authorization phase independently', async () => {
    const ctx = contextOf({ settings, mcpManager: {
      list: () => [{ name: 'demo', configured: true, status, authorization: { id: 'a', phase: 'waiting-browser' } }],
    } })
    await mcpCommand(ctx, 'list')
    expect(allText(ctx)).toContain('waiting for authorization (missing) · OAuth waiting-browser')
  })

  it('requires a mounted callback service before starting', async () => {
    const startAuthorization = vi.fn()
    const ctx = contextOf({ settings, mcpManager: {
      list: () => [{ name: 'demo', configured: true, status }], startAuthorization,
    } })
    await mcpCommand(ctx, 'auth demo')
    expect(startAuthorization).not.toHaveBeenCalled()
    expect(allText(ctx)).toContain('Enable mcp-oauth-webserver')
  })

  it.each(['cancelled', 'authorized'] as const)('reports the Host result %s after an Escape', async phase => {
    const controller = new AbortController()
    let attempt: McpOAuthAttemptView = { id: 'a', phase: 'waiting-browser', authorizationUrl: 'http://localhost/authorize' }
    const cancelAuthorization = vi.fn(async () => { attempt = { id: 'a', phase } })
    const signOut = vi.fn()
    const ctx = { ...contextOf({ settings, webServer: {}, mcpManager: {
      list: () => [{ name: 'demo', configured: true, status, authorization: attempt }],
      startAuthorization: async () => attempt, cancelAuthorization, signOut,
    } }), signal: controller.signal }
    const running = mcpCommand(ctx, 'auth demo')
    await Promise.resolve()
    controller.abort()
    await running
    expect(cancelAuthorization).toHaveBeenCalledWith('demo', 'a')
    expect(signOut).not.toHaveBeenCalled()
    expect(allText(ctx)).toContain('MCP OAuth demo · ' + phase)
  })

  it('does not report a different attempt as successful', async () => {
    vi.useFakeTimers()
    try {
      const original: McpOAuthAttemptView = { id: 'original', phase: 'waiting-browser' }
      const ctx = contextOf({ settings, webServer: {}, mcpManager: {
        startAuthorization: async () => original,
        list: () => [{ name: 'demo', configured: true, status, authorization: { id: 'new', phase: 'authorized' } }],
      } })
      const running = mcpCommand(ctx, 'auth demo')
      await vi.advanceTimersByTimeAsync(1000)
      await running
      expect(allText(ctx)).toContain('attempt is no longer available')
      expect(allText(ctx)).not.toContain(' · authorized')
    } finally {
      vi.useRealTimers()
    }
  })

  it('skips /mcp reload while an OAuth authorization is in progress', async () => {
    const restart = vi.fn(async () => undefined)
    const ctx = contextOf({ settings, mcpManager: {
      list: () => [{ name: 'demo', configured: true, status, authorization: { id: 'a', phase: 'waiting-browser' } }],
      restart,
    } })
    await mcpCommand(ctx, 'reload demo')
    expect(restart).not.toHaveBeenCalled()
    expect(allText(ctx)).toContain('Restart skipped.')
  })

  it('requires confirmation before signing out of an MCP OAuth server', async () => {
    const signOut = vi.fn(async () => undefined)
    const ctx = contextOf({ settings, mcpManager: {
      list: () => [{ name: 'demo', configured: true, status }],
      signOut,
    } })
    vi.mocked(showChoice).mockResolvedValueOnce('cancel')
    await mcpCommand(ctx, 'signout demo')
    expect(signOut).not.toHaveBeenCalled()

    vi.mocked(showChoice).mockResolvedValueOnce('signout')
    await mcpCommand(ctx, 'signout demo')
    expect(signOut).toHaveBeenCalledWith('demo')
    expect(allText(ctx)).toContain('Signed out of MCP server demo.')
  })
})

describe('/status and /help surface', () => {
  it('shows the active working directory in /status and handles service failures', () => {
    const base = contextOf({ workingDirectory: { get: () => '/worktree' } })
    const active = { id: 'session-1', agent: { status: 'idle', options: {}, session: { header: { cwd: '/original', createdAt: 1 }, snapshotEvents: () => [] } } } as unknown as CommandContext['active']
    statusCommand({ ...base, active })
    expect(allText(base)).toContain('Directory: /worktree')

    const broken = contextOf({ workingDirectory: { get: () => { throw new Error('unavailable') } } })
    statusCommand({ ...broken, active })
    expect(allText(broken)).toContain('Directory: Workspace unavailable')
  })

  it('documents /context summary and /mcp OAuth subcommands in HELP_LINES', () => {
    const joined = HELP_LINES.join('\n')
    expect(joined).toContain('/context [threshold [percent] | summary [event-seq]]')
    expect(joined).toContain('/mcp [add|list|reload [name]|probe <name>|remove <name>|auth <name>|signout <name>]')
  })
})

describe('notice timestamps', () => {
  const createdAt = Date.UTC(2026, 9, 22, 0, 51, 19)

  it('lists stored sessions with the host-local creation time', async () => {
    const ctx = contextOf({
      sessionPersistence: {
        list: async () => [{ header: { id: 'native-tui-1', cwd: '/tmp/work', createdAt } }],
      },
    })
    await sessionsCommand(ctx)
    expect(allText(ctx)).toContain(formatLocalTimestamp(createdAt))
    expect(allText(ctx)).not.toContain('Z')
  })

  it('lists subagents with the host-local dispatch time', async () => {
    const ctx = contextOf({
      subagents: {
        listChildren: async () => [{ id: 'native-tui-child', createdAt, mode: 'continuable', label: 'read app' }],
      },
    })
    await agentsCommand(ctx)
    expect(allText(ctx)).toContain(formatLocalTimestamp(createdAt))
  })

  it('renders recursive subagent rows as a tree', async () => {
    const ctx = contextOf({
      subagents: {
        listDescendants: async () => [
          { id: 'child-1', kind: 'child', parentId: 'session-1', depth: 1, path: 'researcher', mode: 'continuable', activity: 'running', hasChildren: true },
          { id: 'child-2', kind: 'child', parentId: 'child-1', depth: 2, name: 'reviewer', mode: 'one-shot', activity: 'inactive', hasChildren: false },
          { id: 'child-3', kind: 'diagnostic', parentId: 'child-1', depth: 2, reason: 'corrupt' },
        ],
      },
    })
    await agentsCommand(ctx)
    const text = allText(ctx)
    expect(text).toContain('researcher')
    expect(text).toContain('  reviewer')
    expect(text).toContain('[unavailable] child-3')
    expect(text).toContain('running')
    expect(text).toContain('has children')
  })

  it('lists background jobs with the host-local dispatch time', () => {
    const ctx = contextOf({
      jobs: {
        list: () => [{ id: 'job-1', status: 'running', kind: 'bash', label: 'build', startedAt: createdAt }],
        kill: () => 'requested',
      },
    })
    jobsCommand(ctx, '')
    expect(allText(ctx)).toContain(formatLocalTimestamp(createdAt))
  })
})

describe('settings command routing', () => {
  const descriptor = {
    ns: 'mcp-manager',
    value: { servers: {} },
    schema: { type: 'object', dict: { servers: { type: 'object' } } },
    revision: 3,
    applies: 'live' as const,
    autoGenerate: true,
    secrets: [],
  }

  it('rejects an unknown edit namespace without opening the editor', async () => {
    const ctx = contextOf({ settings: { describe: () => [descriptor], update: async () => undefined, mutate: async () => undefined } })
    await settingsCommand(ctx, 'edit ghost')
    expect(allText(ctx)).toContain('No active settings namespace "ghost".')
  })

  it('prints the /settings items usage when the field is missing', async () => {
    const ctx = contextOf({ settings: { describe: () => [descriptor], update: async () => undefined, mutate: async () => undefined } })
    await settingsCommand(ctx, 'items mcp-manager')
    expect(allText(ctx)).toContain('Usage: /settings items <namespace> <array-field>')
  })

  it('refuses an undeclared array field', async () => {
    const ctx = contextOf({ settings: { describe: () => [descriptor], update: async () => undefined, mutate: async () => undefined } })
    await settingsCommand(ctx, 'items mcp-manager missing')
    expect(allText(ctx)).toContain('is not declared')
  })

  it('applies a scripted settings patch through update with its revision', async () => {
    const calls: { ns: string; patch: object; revision?: number }[] = []
    const ctx = contextOf({
      settings: {
        describe: () => [descriptor],
        update: async (ns: string, patch: object, revision?: number) => { calls.push({ ns, patch, revision }) },
        mutate: async () => undefined,
      },
    })
    await settingsCommand(ctx, 'set mcp-manager {"servers":{"demo":{}}}')
    expect(calls).toEqual([{ ns: 'mcp-manager', patch: { servers: { demo: {} } }, revision: 3 }])
    expect(allText(ctx)).toContain('Settings updated: mcp-manager')
  })

  it('summarizes namespaces for /settings list', async () => {
    const ctx = contextOf({ settings: { describe: () => [descriptor], update: async () => undefined, mutate: async () => undefined } })
    await settingsCommand(ctx, 'list')
    expect(allText(ctx)).toContain('Host settings namespaces:')
    expect(allText(ctx)).toContain('mcp-manager')
  })

  it('prints usage for an unknown subcommand', async () => {
    const ctx = contextOf({ settings: { describe: () => [descriptor], update: async () => undefined, mutate: async () => undefined } })
    await settingsCommand(ctx, 'nonsense')
    expect(allText(ctx)).toContain('Usage: /settings')
  })
})

describe('codex provider discovery guard', () => {
  it('refuses to discover openai-codex models and points at the account catalogue', async () => {
    const discoverModels = vi.fn()
    const mutate = vi.fn(async () => undefined)
    const ctx = contextOf({
      settings: {
        describe: () => [{
          ns: 'llm-pi-ai',
          value: { providers: { 'openai-codex': { models: [] } } },
          revision: 1,
        }],
        mutate,
      },
      llm: {
        listProviders: () => [{ id: 'openai-codex' }],
        listConfigurableProviders: () => [],
        listModels: async () => [],
        discoverModels,
      },
    })
    await providerCommand(ctx, 'models openai-codex')
    expect(discoverModels).not.toHaveBeenCalled()
    expect(mutate).not.toHaveBeenCalled()
    expect(allText(ctx)).toContain('/codex models refresh')
  })
})

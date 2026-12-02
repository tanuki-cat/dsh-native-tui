/**
 * `/mcp`: list, add, remove, restart, and probe MCP servers in the `mcp-manager` namespace.
 *
 * @module dsh-native-tui/ui/commands/mcp
 */

import { showChoice, showTextInput } from '../dialogs.js'
import { mcpAuthorizationInProgress } from '../../runtime/mcp-recovery.js'
import type { CommandContext } from './context.js'
import type { McpManagedServerStatus, McpManagerService, McpOAuthAttemptView, McpProbeResultLike, SettingsService } from './services.js'
import { NL, errorMessage } from './shared.js'

/** Re-read the mcp-manager revision before a confirmation-delayed write. */
function currentMcpRevision(settings: SettingsService, fallback: number): number {
  return settings.describe({ redactSecrets: true }).find(row => row.ns === 'mcp-manager')?.revision ?? fallback
}

/** The `/mcp` command. */
export async function mcpCommand(ctx: CommandContext, args: string): Promise<void> {
  const settings = ctx.host.get('settings') as unknown as SettingsService | undefined
  if (settings === undefined) {
    ctx.notice('warning', 'The settings service is unavailable in this profile.')
    return
  }
  const descriptor = settings.describe({ redactSecrets: true }).find(row => row.ns === 'mcp-manager')
  if (descriptor === undefined) {
    ctx.notice('warning', 'The MCP manager is unavailable; enable the dsh-mcp-client integration first.')
    return
  }
  const rawServers = descriptor.value.servers
  const servers: Record<string, Record<string, unknown>> = rawServers !== null && typeof rawServers === 'object' && !Array.isArray(rawServers)
    ? rawServers as Record<string, Record<string, unknown>>
    : {}
  const manager = ctx.host.get('mcpManager') as McpManagerService | undefined

  if (args === '' || args === 'list') {
    if (manager === undefined) {
      ctx.notice('warning', 'The core MCP manager is unavailable; this Host does not mount @deepseek-ai/dsh-mcp-manager.')
      return
    }
    const views = manager.list()
    if (views.length === 0) {
      ctx.notice('info', 'No MCP servers configured. Use /mcp add.')
      return
    }
    const rows = views.map(view => {
      const raw = Object.hasOwn(servers, view.name) ? servers[view.name] : undefined
      const target = describeTarget(raw)
      return view.name + '  ' + describeTransport(raw, view.configured) + (target === '' ? '' : '  ' + target)
        + '  ' + statusLabel(view.status)
        + (view.authorization === undefined ? '' : ' · OAuth ' + view.authorization.phase)
    })
    // A server declared by a `mcp-manager/server` Loader row has no settings entry, so it cannot be edited or
    // removed from here; say where its declaration lives instead of listing every such row as unknown.
    const rowDeclared = views.some(view => view.configured && !Object.hasOwn(servers, view.name))
    ctx.notice('info', 'MCP servers:' + NL + rows.join(NL)
      + (rowDeclared
        ? NL + 'Rows marked "plugin row" come from a Loader row in the profile patch; edit or disable that row there.'
        : '')
      + NL + 'Use /mcp auth <name> to authorize an OAuth server or /mcp signout <name> to remove its grant.')
    return
  }

  if (args === 'add') {
    await addServer(ctx, settings, servers, descriptor.revision, manager)
    return
  }

  const oauthCommand = /^(auth|signout)(?:\s+(.*))?$/u.exec(args)
  if (oauthCommand !== null) {
    const action = oauthCommand[1]
    const name = oauthCommand[2]?.trim() ?? ''
    if (name === '') ctx.notice('warning', 'Usage: /mcp ' + action + ' <name>')
    else if (manager === undefined) ctx.notice('warning', 'The core MCP manager is unavailable.')
    else if (!manager.list().some(view => view.configured && view.name === name)) ctx.notice('warning', 'No configured MCP server "' + name + '".')
    else if (Object.hasOwn(servers, name) && servers[name]?.oauth == null)
      ctx.notice('warning', 'OAuth is not configured for MCP server "' + name + '".')
    else if (action === 'auth') await authorizeServer(ctx, manager, name)
    else await signOutServer(ctx, manager, name)
    return
  }

  if (args.startsWith('remove ')) {
    const name = args.slice('remove '.length).trim()
    if (name === '' || !Object.hasOwn(servers, name)) {
      const declaredByRow = manager !== undefined && manager.list().some(view => view.configured && view.name === name)
      ctx.notice('warning', declaredByRow
        ? 'MCP server "' + name + '" is declared by a Loader row; remove or disable that row in the profile patch instead.'
        : 'No configured MCP server "' + name + '".')
      return
    }
    const confirmed = await showChoice(ctx.tui, ctx.palette, 'Remove MCP server ' + name + '?', [
      { value: 'yes', label: 'Remove', description: 'Remove this server from mcp-manager settings' },
      { value: 'no', label: 'Cancel' },
    ], 'Enter selects · Esc cancels', ctx.signal)
    if (confirmed !== 'yes')
      return
    try {
      // The confirmation can outlive the descriptor read at dispatch time.
      await settings.mutate('mcp-manager', [{ op: 'unset', path: ['servers', name] }], currentMcpRevision(settings, descriptor.revision))
      ctx.notice('info', 'MCP server removed: ' + name + '. The manager reconciles it.')
    }
    catch (error) {
      ctx.notice('error', 'Could not remove MCP server: ' + errorMessage(error))
    }
    return
  }

  if (args === 'probe' || args.startsWith('probe ')) {
    const name = args.slice('probe'.length).trim()
    if (manager === undefined) {
      ctx.notice('warning', 'The core MCP manager is unavailable.')
      return
    }
    if (name === '') {
      ctx.notice('warning', 'Usage: /mcp probe <name>')
      return
    }
    if (!manager.list().some(view => view.name === name)) {
      ctx.notice('warning', 'No configured MCP server "' + name + '".')
      return
    }
    ctx.notice('info', 'Probing MCP server ' + name + '…')
    try {
      const result = await manager.probe(name, { signal: ctx.signal })
      ctx.notice(result.ok ? 'info' : 'error', probeSummary(name, result))
      if (result.cleanupError !== undefined) ctx.notice('warning', 'MCP probe cleanup: ' + result.cleanupError)
    }
    catch (error) {
      ctx.notice('error', 'Could not probe MCP server ' + name + ': ' + errorMessage(error))
    }
    return
  }

  if (args === 'reload' || args.startsWith('reload ')) {
    if (manager === undefined) {
      ctx.notice('warning', 'The core MCP manager is unavailable; this Host does not mount @deepseek-ai/dsh-mcp-manager.')
      return
    }
    const name = args.slice('reload'.length).trim()
    const configured = manager.list().filter(view => view.configured).map(view => view.name)
    if (name !== '' && !configured.includes(name)) {
      ctx.notice('warning', 'No configured MCP server "' + name + '".')
      return
    }
    const targets = name === '' ? configured : [name]
    if (targets.length === 0) {
      ctx.notice('info', 'No MCP servers configured. Use /mcp add.')
      return
    }
    ctx.notice('info', 'Restarting MCP ' + (targets.length === 1 ? targets[0] : targets.length + ' servers') + '…')
    for (const target of targets) {
      if (mcpAuthorizationInProgress(manager.list().find(view => view.name === target)?.authorization?.phase)) {
        ctx.notice('warning', 'MCP server ' + target + ' is authorizing. Restart skipped.')
        continue
      }
      try {
        await manager.restart(target)
      }
      catch (error) {
        ctx.notice('error', 'Could not restart MCP server ' + target + ': ' + errorMessage(error))
        continue
      }
      const status = manager.list().find(view => view.name === target)?.status
      ctx.notice(status?.state === 'connected' ? 'info' : 'warning',
        'MCP server ' + target + ' restarted: ' + stateDescription(status))
    }
    return
  }

  ctx.notice('warning', 'Usage: /mcp [add | list | reload [name] | probe <name> | remove <name> | auth <name> | signout <name>]')
}

/** Hard ceiling for one browser authorization attempt, including its polling wait. */
const AUTHORIZATION_TIMEOUT_MS = 5 * 60 * 1000

async function authorizeServer(ctx: CommandContext, manager: McpManagerService, name: string): Promise<void> {
  if (ctx.host.get('webServer') === undefined) {
    ctx.notice('warning', 'Enable mcp-oauth-webserver in this profile to receive the OAuth callback.')
    return
  }
  ctx.signal.throwIfAborted()
  const started = await manager.startAuthorization(name)
  const current = () => {
    const view = manager.list().find(server => server.name === name)?.authorization
    return view?.id === started.id ? view : undefined
  }
  // The polling loop otherwise waits forever for a phase that never arrives;
  // the deadline is combined with the dispatch signal so Escape still wins.
  const deadline = new AbortController()
  const timer = setTimeout(
    () => deadline.abort(new Error('MCP authorization timed out')),
    AUTHORIZATION_TIMEOUT_MS,
  )
  const signal = AbortSignal.any([ctx.signal, deadline.signal])
  let attempt: McpOAuthAttemptView | undefined = started
  let phase: McpOAuthAttemptView['phase'] | undefined
  let url: string | undefined
  try {
    while (attempt !== undefined && mcpAuthorizationInProgress(attempt.phase)) {
      signal.throwIfAborted()
      if (attempt.phase !== phase || attempt.authorizationUrl !== url) {
        phase = attempt.phase
        url = attempt.authorizationUrl
        ctx.notice('info', 'MCP OAuth ' + name + ' · ' + phase + (url === undefined ? '' : NL + 'Copy into your browser: ' + url))
      }
      await waitForRetry(1000, signal)
      attempt = current()
    }
  } catch (error) {
    if (!signal.aborted) throw error
    try { await manager.cancelAuthorization(name, started.id) }
    catch (cleanupError) {
      ctx.notice('error', 'Could not cancel MCP OAuth ' + name + ': ' + errorMessage(cleanupError))
      return
    }
    if (!ctx.signal.aborted) {
      ctx.notice('error', 'MCP OAuth ' + name + ' timed out after 5 minutes; start it again when ready.')
      return
    }
    attempt = current()
  }
  finally {
    clearTimeout(timer)
  }
  if (attempt === undefined) {
    ctx.notice('warning', 'MCP OAuth ' + name + ' attempt is no longer available.')
    return
  }
  ctx.notice(attempt.phase === 'failed' ? 'error' : 'info',
    'MCP OAuth ' + name + ' · ' + attempt.phase + (attempt.lastError === undefined ? '' : ': ' + attempt.lastError))
}

async function signOutServer(ctx: CommandContext, manager: McpManagerService, name: string): Promise<void> {
  const choice = await showChoice(ctx.tui, ctx.palette, 'Sign out of MCP server ' + name + '?', [
    { value: 'cancel', label: 'Cancel', description: 'Keep the current grant' },
    { value: 'signout', label: 'Sign out', description: 'Remove the saved OAuth grant' },
  ], 'Enter selects · Esc cancels', ctx.signal)
  if (choice !== 'signout') return
  ctx.signal.throwIfAborted()
  await manager.signOut(name)
  ctx.notice('info', 'Signed out of MCP server ' + name + '.')
}

/** Walk the interactive `/mcp add` flow and write the server row. */
async function addServer(
  ctx: CommandContext,
  settings: SettingsService,
  servers: Record<string, Record<string, unknown>>,
  revision: number,
  manager: McpManagerService | undefined,
): Promise<void> {
  const name = await showTextInput(ctx.tui, ctx.palette, 'MCP server name', 'github', '[A-Za-z0-9_-]{1,32}; unique · Esc cancels', ctx.signal)
  if (name === undefined)
    return
  if (!/^[A-Za-z0-9_-]{1,32}$/u.test(name) || name === '__proto__' || name === 'constructor' || name === 'prototype') {
    ctx.notice('warning', 'MCP server name must match [A-Za-z0-9_-]{1,32} and not be a reserved prototype key.')
    return
  }
  if (Object.hasOwn(servers, name)) {
    const confirmed = await showChoice(ctx.tui, ctx.palette, 'MCP server ' + name + ' already exists', [
      { value: 'replace', label: 'Replace', description: 'Overwrite this server configuration' },
      { value: 'cancel', label: 'Cancel' },
    ], 'Enter selects · Esc cancels', ctx.signal)
    if (confirmed !== 'replace')
      return
  }
  const transport = await showChoice(ctx.tui, ctx.palette, 'MCP transport', [
    { value: 'stdio', label: 'stdio', description: 'Spawn a local MCP server process' },
    { value: 'streamable-http', label: 'Streamable HTTP', description: 'Connect to an HTTP MCP endpoint' },
  ], 'Enter selects · Esc cancels', ctx.signal)
  if (transport === undefined)
    return
  let config: Record<string, unknown>
  if (transport === 'stdio') {
    const command = await showTextInput(ctx.tui, ctx.palette, 'MCP command', 'npx', 'Executable without shell interpolation · Esc cancels', ctx.signal)
    if (command === undefined)
      return
    if (command.trim() === '') {
      ctx.notice('warning', 'MCP command must not be empty.')
      return
    }
    const argsRaw = await showTextInput(ctx.tui, ctx.palette, 'MCP arguments', '[]', 'Space-separated, or a JSON string array; empty uses no arguments · Esc cancels', ctx.signal, undefined, true)
    if (argsRaw === undefined)
      return
    let argsValue: string[] = []
    if (argsRaw.trim() !== '') {
      try {
        const parsed = argsRaw.trim().startsWith('[') ? JSON.parse(argsRaw) : argsRaw.trim().split(/\s+/u)
        if (!Array.isArray(parsed) || parsed.some((value: unknown) => typeof value !== 'string'))
          throw new Error('arguments must be strings')
        argsValue = parsed as string[]
      }
      catch (error) {
        ctx.notice('error', 'Invalid MCP arguments: ' + errorMessage(error))
        return
      }
    }
    const envRaw = await showTextInput(ctx.tui, ctx.palette, 'MCP environment JSON', '{}', 'Optional JSON object; empty merges nothing over the scrubbed environment · Esc cancels', ctx.signal, undefined, true)
    if (envRaw === undefined)
      return
    let envValue: Record<string, unknown> | undefined
    if (envRaw.trim() !== '' && envRaw.trim() !== '{}') {
      try {
        const parsed: unknown = JSON.parse(envRaw)
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
          throw new Error('environment must be a JSON object')
        if (Object.values(parsed).some(value => typeof value !== 'string'))
          throw new Error('environment values must be strings')
        envValue = parsed as Record<string, unknown>
      }
      catch (error) {
        ctx.notice('error', 'Invalid MCP environment: ' + errorMessage(error))
        return
      }
    }
    config = {
      transport,
      command,
      args: argsValue,
      ...(envValue === undefined ? {} : { env: envValue }),
    }
  }
  else {
    const url = await showTextInput(ctx.tui, ctx.palette, 'MCP endpoint URL', 'http://localhost:3000/mcp', 'Streamable HTTP endpoint · Esc cancels', ctx.signal)
    if (url === undefined)
      return
    const auth = await showChoice(ctx.tui, ctx.palette, 'MCP authentication', [
      { value: 'headers', label: 'None or custom headers' },
      { value: 'oauth', label: 'OAuth' },
    ], 'Enter selects · Esc cancels', ctx.signal)
    if (auth === undefined) return
    const headersRaw = await showTextInput(ctx.tui, ctx.palette, 'MCP headers JSON', '{}', 'Optional JSON object of request headers · Esc cancels', ctx.signal, '{}')
    if (headersRaw === undefined)
      return
    let headersValue: Record<string, unknown> | undefined
    if (headersRaw.trim() !== '' && headersRaw.trim() !== '{}') {
      try {
        const parsed: unknown = JSON.parse(headersRaw)
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
          throw new Error('headers must be a JSON object')
        if (Object.values(parsed).some(value => typeof value !== 'string'))
          throw new Error('header values must be strings')
        headersValue = parsed as Record<string, unknown>
      }
      catch (error) {
        ctx.notice('error', 'Invalid MCP headers: ' + errorMessage(error))
        return
      }
    }
    config = {
      transport,
      url,
      ...(headersValue === undefined ? {} : { headers: headersValue }),
    }
    if (auth === 'oauth') {
      if (Object.keys(headersValue ?? {}).some(key => key.toLowerCase() === 'authorization')) {
        ctx.notice('warning', 'Remove the Authorization header when using MCP OAuth.')
        return
      }
      const previous = (Object.hasOwn(servers, name) ? servers[name]?.oauth : undefined) as { credentialKey?: string; clientId?: string; scope?: string } | undefined
      const clientId = await showTextInput(ctx.tui, ctx.palette, 'MCP OAuth client ID', '', 'Optional · Enter accepts · Esc cancels', ctx.signal, previous?.clientId, true)
      if (clientId === undefined) return
      const scope = await showTextInput(ctx.tui, ctx.palette, 'MCP OAuth scope', '', 'Optional · Enter accepts · Esc cancels', ctx.signal, previous?.scope, true)
      if (scope === undefined) return
      config.oauth = {
        credentialKey: previous?.credentialKey ?? 'mcp-client/' + name,
        ...(clientId.trim() === '' ? {} : { clientId: clientId.trim() }),
        ...(scope.trim() === '' ? {} : { scope: scope.trim() }),
      }
    }
  }
  try {
    ctx.notice('info', 'Applying MCP server ' + name + '…')
    // The wizard can take minutes; write against the revision read just now
    // instead of the one captured before the first prompt.
    await settings.mutate('mcp-manager', [{ op: 'set', path: ['servers', name], value: config }], currentMcpRevision(settings, revision))
    ctx.notice('info', 'MCP server saved: ' + name + ' · ' + transport + '. Checking its connection…')
    if (manager === undefined) return
    let status: McpManagedServerStatus | undefined
    try {
      status = await waitForStatus(manager, name, ctx.signal)
    }
    catch {
      // The save is durable; an aborted wait is reported by /mcp list later.
      return
    }
    ctx.notice(status?.state === 'connected' ? 'info' : 'warning',
      'MCP server ' + name + ': ' + stateDescription(status))
  }
  catch (error) {
    ctx.notice('error', 'Could not save MCP server: ' + errorMessage(error))
  }
}

/**
 * Pause between two status reads, ending early when the dispatch is cancelled.
 * @param ms - how long to wait when nobody cancels.
 * @param signal - cancellation of the command that is waiting.
 */
export function waitForRetry(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolvePause, rejectPause) => {
    // An already-aborted signal never replays its event to a later listener, so
    // the cancellation has to be read before the pause starts.
    if (signal.aborted) {
      rejectPause(signal.reason)
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const onAbort = (): void => {
      if (timer !== undefined) clearTimeout(timer)
      rejectPause(signal.reason)
    }
    timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolvePause() }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** Wait for a newly configured server to leave its transient startup states. */
async function waitForStatus(
  manager: McpManagerService,
  name: string,
  signal: AbortSignal,
): Promise<McpManagedServerStatus | undefined> {
  for (let attempt = 0; attempt < 20; attempt++) {
    signal.throwIfAborted()
    const status = manager.list().find(view => view.name === name)?.status
    if (status !== undefined && status.state !== 'connecting' && status.state !== 'reconnecting') return status
    await waitForRetry(250, signal)
  }
  return manager.list().find(view => view.name === name)?.status
}

/** Transport shown in the server list, or where the server is declared when settings do not hold it. */
function describeTransport(raw: Record<string, unknown> | undefined, configured: boolean): string {
  if (typeof raw?.transport === 'string') return raw.transport
  // A settings entry without a usable transport is a configuration defect; a configured server with no
  // settings entry was registered by a plugin row for its own lifetime.
  if (raw !== undefined) return 'unknown'
  return configured ? 'plugin row' : '(not configured)'
}

/** Transport target shown in the server list. */
function describeTarget(raw: Record<string, unknown> | undefined): string {
  if (raw === undefined) return ''
  const target = raw.transport === 'stdio'
    ? [typeof raw.command === 'string' ? raw.command : '', ...(Array.isArray(raw.args) ? raw.args.map(String) : [])].filter(Boolean).join(' ')
    : typeof raw.url === 'string' ? raw.url : ''
  return target.length > 72 ? target.slice(0, 69) + '...' : target
}

/** Collapsed connection state with the Host diagnostic. */
function statusLabel(status: McpManagedServerStatus): string {
  const detail = status.lastError ?? status.result?.cleanupError
  const suffix = detail === undefined ? '' : ': ' + detail.slice(0, 110)
  switch (status.state) {
    case 'connected': return 'connected' + (status.toolCount === undefined ? '' : ' · ' + String(status.toolCount) + ' tools')
    case 'disabled': return 'disabled'
    case 'connecting': return 'connecting'
    case 'reconnecting': return 'reconnecting' + (status.attempt === undefined ? '' : ' (attempt ' + String(status.attempt) + ')')
    case 'waiting-credentials': return 'waiting for credentials'
    case 'waiting-authorization': return 'waiting for authorization'
      + (status.reason === undefined ? '' : ' (' + status.reason + ')')
    case 'closed': return 'closed'
    case 'failed': return 'failed' + (status.reason === undefined ? '' : ' (' + status.reason + ')') + suffix
  }
}

/** Plain state text for a restart receipt. */
function stateDescription(status: McpManagedServerStatus | undefined): string {
  if (status === undefined) return 'not loaded'
  const reason = status.reason === undefined ? '' : ' (' + status.reason + ')'
  const detail = status.lastError ?? status.result?.cleanupError
  return status.state + reason + (detail === undefined ? '' : ' · ' + detail.slice(0, 160))
}

/** One-line probe receipt. */
function probeSummary(name: string, result: McpProbeResultLike): string {
  if (!result.ok) return 'MCP probe ' + name + ' failed at ' + (result.stage ?? 'unknown') + ': ' + (result.message ?? 'unknown error')
  const identity = result.serverInfo === undefined ? '' : ' · ' + result.serverInfo.name + (result.serverInfo.version === undefined ? '' : ' ' + result.serverInfo.version)
  const tools = String(result.toolNames?.length ?? 0) + ' tool(s)' + (result.truncated === true ? ' (truncated)' : '')
  return 'MCP probe ' + name + ' ok' + identity + ' · ' + tools + (result.durationMs === undefined ? '' : ' · ' + String(result.durationMs) + 'ms')
}

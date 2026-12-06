/**
 * `/workspaces` command.
 *
 * @module dsh-native-tui/ui/commands/workspace
 */

import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { createHostSession, type HostSession } from '../../runtime/agent.js'
import { showChoice } from '../dialogs.js'
import type { CommandContext } from './context.js'
import type { WorkspaceRow, WorkspaceService } from './services.js'
import { NL, errorMessage, sessionCwd } from './shared.js'

/** Start a session in another directory, keeping the current preset. */
export type SwitchToSession = (next: () => Promise<HostSession>) => Promise<void>

/** The agent preset new sessions should use. */
export type PresetForNewSession = () => string | undefined

/**
 * The `/workspaces` command.
 * @param ctx - command context.
 * @param args - the text after the command name.
 * @param switchTo - the app's session switch, which disposes the old session.
 * @param selectedPreset - the preset a new session should inherit.
 */
export async function workspacesCommand(
  ctx: CommandContext,
  args: string,
  switchTo: SwitchToSession,
  selectedPreset: PresetForNewSession,
  openNewSession?: (cwd: string, preset?: string) => Promise<HostSession>,
): Promise<void> {
  const workspaceService = ctx.host.get('workspaceRegistry') as unknown as WorkspaceService | undefined
  if (workspaceService === undefined) {
    ctx.notice('warning', 'The workspace registry is unavailable.')
    return
  }
  if (args === '') {
    const currentPath = sessionCwd(ctx)
    const rows = workspaceService.list()
    if (rows.length === 0) {
      ctx.notice('info', 'No workspaces. Use /workspaces new <path>.')
      return
    }
    ctx.notice('info', 'Workspaces:' + NL + rows.map(row => {
      const marker = row.path === currentPath ? '*' : ' '
      return marker + ' ' + row.id + '  ' + row.title + '  ' + row.path + '  (' + String(row.sessionIds.length) + ' sessions)'
    }).join(NL) + NL + 'Use /workspaces use <id|path> to start a session there.')
    return
  }
  const parts = args.split(/\s+/u)
  const subcommand = parts[0] ?? ''
  const rest = args.slice(subcommand.length).trim()
  if (subcommand === 'new') {
    if (rest === '') {
      ctx.notice('warning', 'Usage: /workspaces new <path> [title]')
      return
    }
    const firstSpace = rest.indexOf(' ')
    const path = firstSpace === -1 ? rest : rest.slice(0, firstSpace)
    const title = firstSpace === -1 ? undefined : rest.slice(firstSpace + 1).trim()
    try {
      const created = await workspaceService.create(path, title === '' ? undefined : title)
      ctx.notice('info', 'Workspace created: ' + created.id + '  ' + created.path)
    } catch (error) {
      ctx.notice('error', 'Could not create workspace: ' + errorMessage(error))
    }
    return
  }
  if (subcommand === 'use') {
    if (rest === '') {
      ctx.notice('warning', 'Usage: /workspaces use <id|path>')
      return
    }
    if (ctx.active.agent.status === 'running') {
      ctx.notice('warning', 'Wait for the running turn to finish before /workspaces use, or run /cancel first.')
      return
    }
    try {
      const workspace = workspaceService.get(rest) ?? await workspaceService.resolveByPath(rest)
      if (workspace === undefined) {
        ctx.notice('warning', 'No workspace matches ' + rest)
        return
      }
      const preset = selectedPreset() ?? ctx.config.agentPreset
      await switchTo(() => openNewSession !== undefined ? openNewSession(workspace.path, preset) : createHostSession(ctx.host, {
        ...ctx.config,
        sessionId: undefined,
        cwd: workspace.path,
        agentPreset: preset,
      }))
    } catch (error) {
      ctx.notice('error', 'Could not switch workspace: ' + errorMessage(error))
    }
    return
  }
  if (subcommand === 'pin' || subcommand === 'unpin') {
    const id = rest === '' ? ctx.active.id : rest as SessionId
    try {
      if (subcommand === 'pin') await workspaceService.pinSession(id)
      else await workspaceService.unpinSession(id)
      ctx.notice('info', (subcommand === 'pin' ? 'Pinned ' : 'Unpinned ') + id)
    } catch (error) {
      ctx.notice('error', 'Could not ' + subcommand + ' session: ' + errorMessage(error))
    }
    return
  }
  if (subcommand === 'archive-all') {
    await archiveAll(ctx, workspaceService, rest)
    return
  }
  if (subcommand === 'archive' || subcommand === 'unarchive') {
    if (rest === '') {
      ctx.notice('warning', 'Usage: /workspaces ' + subcommand + ' <session-id>')
      return
    }
    if (subcommand === 'archive' && rest === ctx.active.id) {
      ctx.notice('warning', 'Refusing to archive the active session; switch to another session first.')
      return
    }
    try {
      if (subcommand === 'archive') await workspaceService.archiveSession(rest as SessionId)
      else await workspaceService.unarchiveSession(rest as SessionId)
      ctx.notice('info', (subcommand === 'archive' ? 'Archived ' : 'Unarchived ') + rest)
    } catch (error) {
      ctx.notice('error', 'Could not ' + subcommand + ' session: ' + errorMessage(error))
    }
    return
  }
  ctx.notice('warning', 'Usage: /workspaces [new <path> [title] | use <id|path> | pin|unpin|archive|unarchive <id> | archive-all [<workspace-id>]]')
}

/**
 * Archive every unarchived session of one workspace after confirmation. The
 * active session is refused before the Host call: the registry has no exclusion
 * option, and archiving the conversation on screen would hide it from later
 * listings. The Host itself refuses the whole write while any member is active.
 * @param ctx - command context.
 * @param service - the workspace registry.
 * @param target - workspace id, or empty for the current directory's workspace.
 */
async function archiveAll(ctx: CommandContext, service: WorkspaceService, target: string): Promise<void> {
  if (service.archiveAllSessions === undefined) {
    ctx.notice('warning', 'This Host does not expose archive-all; archive sessions one at a time.')
    return
  }
  let workspace: WorkspaceRow | undefined
  try {
    workspace = target === '' ? await service.resolveByPath(sessionCwd(ctx)) : service.get(target)
  }
  catch (error) {
    ctx.notice('error', 'Could not resolve workspace: ' + errorMessage(error))
    return
  }
  if (workspace === undefined) {
    ctx.notice('warning', target === '' ? 'No workspace matches the current directory.' : 'No workspace matches ' + target)
    return
  }
  if (workspace.sessionIds.includes(ctx.active.id)) {
    ctx.notice('warning', 'Refusing to archive all sessions in ' + workspace.path
      + ' while the active session belongs to it; switch to a session outside this workspace first.')
    return
  }
  const archived = new Set(service.archivedSessionIds)
  const candidates = workspace.sessionIds.filter(id => !archived.has(id))
  if (candidates.length === 0) {
    ctx.notice('info', 'No unarchived sessions in ' + workspace.path + '.')
    return
  }
  const choice = await showChoice(ctx.tui, ctx.palette,
    'Archive all ' + String(candidates.length) + ' session(s) in ' + workspace.path + '?',
    [
      { value: 'no', label: 'Cancel' },
      { value: 'yes', label: 'Archive all', description: 'Includes sessions created by other front doors.' },
    ],
    'Workspace-wide operation · Enter selects · Esc cancels', ctx.signal)
  if (choice !== 'yes' || ctx.signal.aborted) return
  try {
    const ids = await service.archiveAllSessions(workspace.id)
    const shown = ids.slice(0, 6).join(', ') + (ids.length > 6 ? ', …' : '')
    ctx.notice('info', 'Archived ' + String(ids.length) + ' session(s)' + (ids.length === 0 ? '.' : ': ' + shown))
  }
  catch (error) {
    if (error instanceof Error && error.name === 'WorkspaceActiveSessionsError') {
      const active = (error as Error & { sessions?: readonly { sessionId?: string }[] }).sessions ?? []
      ctx.notice('warning', 'Nothing archived; active sessions: '
        + (active.length === 0 ? 'unknown' : active.map(row => row.sessionId ?? 'unknown').join(', ')))
      return
    }
    ctx.notice('error', 'Could not archive workspace sessions: ' + errorMessage(error))
  }
}

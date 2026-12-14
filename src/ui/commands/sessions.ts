/**
 * `/sessions`: the stored-session list notice.
 *
 * The switch itself stays in `app.ts`, because it owns the live session, the
 * transcript and the subscriptions the switch has to tear down and rebuild.
 *
 * @module dsh-native-tui/ui/commands/sessions
 */

import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session/types'
import { ownStoredSessions, selectListedSessions } from '../../runtime/session-list.js'
import { readCachedSessionTitle, readSessionTitle } from '../../runtime/projections.js'
import { nextForkTitle } from '../../runtime/session-fork.js'
import { forkHostSession, type HostSession } from '../../runtime/agent.js'
import { debug } from '../../debug.js'
import { formatLocalTimestamp } from '../format-time.js'
import { showSearchChoice } from '../dialogs.js'
import type { CommandContext } from './context.js'
import type { SessionProjectionsService, SessionTitleService } from './services.js'
import { NL, errorMessage } from './shared.js'

/** How many stored sessions one notice lists. */
export const MAX_LISTED_SESSIONS = 12

/** Switches the visible Session after a fork, supplied by the command router. */
export type ForkSwitch = (next: () => Promise<HostSession>) => Promise<void>

/** The persisted-session service, narrowed to what the list needs. */
interface SessionPersistence {
  list(): Promise<readonly { header: SessionHeader }[]>
}

/** One stored row with its accepted title, when one can be read. */
interface TitledStoredSession extends SessionHeader {
  readonly title?: string
}

/** Read the title for one stored header, preferring the live projection for the active Session. */
function storedSessionTitle(
  ctx: CommandContext,
  projections: SessionProjectionsService | undefined,
  header: SessionHeader,
): string | undefined {
  if (header.id === ctx.active.id && ctx.active.agent?.session !== undefined) {
    const live = readSessionTitle(projections, ctx.active.agent.session)
    if (live !== undefined) return live
  }
  return readCachedSessionTitle(projections, header)
}

/** Attach accepted titles to the stored Session rows the terminal owns. */
function titledRows(ctx: CommandContext, headers: readonly SessionHeader[]): TitledStoredSession[] {
  const projections = ctx.host.get('sessionProjections') as SessionProjectionsService | undefined
  return ownStoredSessions(headers).map(header => {
    const title = storedSessionTitle(ctx, projections, header)
    return title === undefined ? header : { ...header, title }
  })
}

/** Switch without replacing the text currently being composed. */
export async function pickStoredSession(ctx: CommandContext): Promise<string | undefined> {
  const persistence = ctx.host.get('sessionPersistence') as SessionPersistence | undefined
  if (persistence === undefined) {
    ctx.notice('warning', 'Session persistence is unavailable.')
    return undefined
  }
  try {
    const registry = ctx.host.get('workspaceRegistry') as { readonly archivedSessionIds: readonly string[] } | undefined
    const rows = titledRows(ctx, (await persistence.list()).map(row => row.header))
      .filter(row => !registry?.archivedSessionIds.includes(row.id))
    const { shown } = selectListedSessions(rows, ctx.active.id, 100)
    return await showSearchChoice(ctx.tui, ctx.palette, 'Switch session · drafts stay with their session', shown.map(row => ({
      value: row.id, label: (row.id === ctx.active.id ? '* ' : '  ') + (row.title ?? row.id),
      description: (row.title === undefined ? '' : row.id + ' · ') + (row.cwd ?? '') + ' · ' + formatLocalTimestamp(row.createdAt),
    })), 'Type to filter · Enter switches · Esc cancels', ctx.signal)
  } catch (error) {
    ctx.notice('error', 'Could not list sessions: ' + errorMessage(error))
    return undefined
  }
}

/** The `/sessions` command. */
export async function sessionsCommand(ctx: CommandContext): Promise<void> {
  const persistence = ctx.host.get('sessionPersistence') as SessionPersistence | undefined
  if (persistence === undefined) {
    ctx.notice('warning', 'Session persistence is unavailable; only the current session can be used.')
    return
  }
  try {
    const all = (await persistence.list()).map(row => row.header)
    const stored = titledRows(ctx, all)
    if (stored.length === 0) {
      ctx.notice('info', all.length === 0
        ? 'No stored sessions yet. Use /new to create one.'
        : 'No sessions created by this terminal yet. Use /new to create one.')
      return
    }
    const selection = selectListedSessions(stored, ctx.active.id, MAX_LISTED_SESSIONS)
    const lines = selection.shown.map(row => {
      const marker = row.id === ctx.active.id ? '*' : ' '
      return marker + ' ' + row.id + (row.title === undefined ? '' : '  ' + row.title)
        + '  ' + (row.cwd ?? '') + '  ' + formatLocalTimestamp(row.createdAt)
    })
    const heading = selection.hidden === 0
      ? 'Sessions:'
      : 'Sessions (' + String(selection.shown.length) + ' of ' + String(stored.length) + ', newest first; '
        + String(selection.hidden) + ' older hidden):'
    ctx.notice('info', heading + NL + lines.join(NL) + NL + 'Use /resume <session-id> to switch.')
  }
  catch (error) {
    ctx.notice('error', 'Could not list sessions: ' + errorMessage(error))
  }
}

/** The `/rename <title>` command. */
export async function renameCommand(ctx: CommandContext, args: string): Promise<void> {
  const title = args.trim()
  if (title === '') {
    ctx.notice('warning', 'Usage: /rename <title>')
    return
  }
  const service = ctx.host.get('sessionTitle') as SessionTitleService | undefined
  if (service === undefined) {
    ctx.notice('warning', 'Session titles are unavailable in this profile.')
    return
  }
  try {
    const accepted = service.rename(ctx.active.agent.session, title)
    ctx.notice('info', 'Session renamed to: ' + accepted.title)
    ctx.renderStatus()
  } catch (error) {
    ctx.notice('error', 'Could not rename session: ' + errorMessage(error))
  }
}

/** Durable titles used by the fork-title suffix allocator; listing failures never block a fork. */
async function takenSessionTitles(ctx: CommandContext, projections: SessionProjectionsService | undefined): Promise<ReadonlySet<string>> {
  const titles = new Set<string>()
  const persistence = ctx.host.get('sessionPersistence') as SessionPersistence | undefined
  if (persistence === undefined) return titles
  try {
    for (const row of await persistence.list()) {
      const title = row.header.id === ctx.active.id
        ? readSessionTitle(projections, ctx.active.agent.session)
        : readCachedSessionTitle(projections, row.header)
      if (title !== undefined) titles.add(title)
    }
  }
  catch (error) {
    debug('fork title lookup failed: ' + errorMessage(error))
  }
  return titles
}

/**
 * `/fork [event-seq]`: branch the current Session at the latest completed turn
 * (or an exact source event seq) and switch to the new child Session.
 */
export async function forkCommand(
  ctx: CommandContext,
  args: string,
  switchTo: ForkSwitch,
  forkHost: typeof forkHostSession = forkHostSession,
): Promise<void> {
  const raw = args.trim()
  let atSeq: number | undefined
  if (raw !== '') {
    if (!/^\d+$/u.test(raw)) {
      ctx.notice('warning', 'Usage: /fork [event-seq] (omit it to branch from the latest completed turn)')
      return
    }
    atSeq = Number(raw)
    if (!Number.isSafeInteger(atSeq)) {
      ctx.notice('warning', 'Usage: /fork [event-seq] (omit it to branch from the latest completed turn)')
      return
    }
  }
  if (ctx.active.agent.status === 'running') {
    ctx.notice('warning', 'Wait for the running turn to finish before /fork, or run /cancel first.')
    return
  }
  const projections = ctx.host.get('sessionProjections') as SessionProjectionsService | undefined
  const sourceTitle = readSessionTitle(projections, ctx.active.agent.session)
  const forkTitle = sourceTitle === undefined
    ? undefined
    : nextForkTitle(sourceTitle, await takenSessionTitles(ctx, projections))
  let child: HostSession
  try {
    child = await forkHost(ctx.host, ctx.active, atSeq)
  }
  catch (error) {
    ctx.notice('error', 'Could not fork session: ' + errorMessage(error))
    return
  }
  let renameFailure: unknown
  if (forkTitle !== undefined) {
    const titles = ctx.host.get('sessionTitle') as SessionTitleService | undefined
    try { titles?.rename(child.agent.session, forkTitle) }
    catch (error) { renameFailure = error }
  }
  await switchTo(async () => child)
  if (renameFailure !== undefined) {
    ctx.notice('warning', 'Forked session, but the title could not be updated: ' + errorMessage(renameFailure))
  }
}

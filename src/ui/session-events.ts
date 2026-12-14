/**
 * The Host event subscriptions that keep the transcript live.
 *
 * The application owns the mutable transcript arrays; this module owns the
 * decision of which event becomes which transcript entry, so the wiring in
 * `app.ts` stays a list of subscriptions.
 *
 * @module dsh-native-tui/ui/session-events
 */

import type { Context } from '@deepseek-ai/cordis'
import type { SessionId, TurnEndReason } from '@deepseek-ai/dsh-session/types'
import type { ChangesSummaryView } from '../runtime/changes.js'
import { formatChangesSummary } from '../runtime/changes.js'
import { formatDeliverables, type PresentedFileView } from '../runtime/deliverables.js'
import type { TranscriptEntry } from './transcript.js'
import type { WaitRetry } from './waiting.js'
import type { SessionProjectionsService } from './commands/services.js'

/** The workspace-changes service slice the live listener reads. */
interface ChangesService {
  summary(sessionId: SessionId, seq: number): ChangesSummaryView | undefined
}

/** What the live listeners write into. */
export interface SessionEventsHost {
  /** Host context, for the service lookups and the event bus. */
  readonly host: Context
  /** The session currently on screen. */
  readonly sessionId: () => SessionId
  /** Append one transcript entry. */
  readonly appendEntry: (entry: TranscriptEntry) => void
  /** Replace the entry list, used to drop a live entry superseded by the durable one. */
  readonly replaceEntries: (update: (entries: readonly TranscriptEntry[]) => TranscriptEntry[]) => void
  /** Notice for a change summary or a presented deliverable. */
  readonly notice: (text: string) => void
  /** Re-render the transcript soon. */
  readonly scheduleTranscript: () => void
  /** Paint the transcript now, ahead of the paced stream interval. */
  readonly scheduleTranscriptNow: () => void
  /** Re-render the status row now. */
  readonly renderStatus: () => void
  /** Push the latest todo snapshot into the fixed strip; omitted re-reads the projection. */
  readonly syncTodo: (todos?: unknown) => void
  /** Re-read the durable goal and process-local activation for the fixed Goal strip. */
  readonly syncGoal: () => void
  /** Record a live attempt's turn/step so its chunks are attributed correctly. */
  readonly beginAttempt: (attemptId: string, turn: number, step: number) => void
  /** Forget a finished attempt. */
  readonly endAttempt: (attemptId: string) => void
  /** Allocate the next live chunk sequence number. */
  readonly nextLiveSeq: () => number
  /** The turn/step recorded for one attempt, when it is known. */
  readonly attemptPosition: (attemptId: string) => { turn: number; step: number } | undefined
  /** A turn or model attempt started; show working status and clear any retry label. */
  readonly beginWait: () => void
  /** A failed attempt scheduled a retry, which is now the reason for waiting. */
  readonly retryScheduled: (retry: WaitRetry) => void
  /** The turn settled; show a receipt for its actual outcome. */
  readonly endWait: (reason: TurnEndReason) => void
}

/** Subscribe the transcript to one session's events. */
export function subscribeSessionEvents(host: SessionEventsHost): () => void {
  const timers: Array<() => void> = []
  const own = (dispose: () => void): void => { timers.push(dispose) }
  /** Root `todo_write` calls awaiting their results, so both ends paint immediately. */
  const todoCalls = new Set<string>()
  const projections = host.host.get('sessionProjections') as SessionProjectionsService | undefined
  if (projections !== undefined) {
    own(projections.onEventChanged((session, changes) => {
      if (session.id !== host.sessionId()) return
      const todos = changes.find(change => change.key === 'todos')
      if (todos !== undefined) host.syncTodo(todos.val)
      if (changes.some(change => change.key === 'goal')) host.syncGoal()
      if (changes.some(change => ['contextPressure', 'contextBreakdown', 'sessionStats', 'workingDirectory', 'title'].includes(change.key))) host.renderStatus()
    }))
  }
  // Activation is process-local and not part of the durable goal projection.
  own((host.host as unknown as {
    on(name: 'goal/activation-changed', callback: (payload: { readonly sessionId?: unknown }) => void): () => void
  }).on('goal/activation-changed', (payload) => {
    if (payload.sessionId === host.sessionId()) host.syncGoal()
  }))

  own(host.host.on('session/event', (session, event) => {
    if (session.id !== host.sessionId()) return
    if (event.type === 'assistant/message' || event.type === 'assistant/attempt') {
      // Either settlement ends the step's transient rows. An attempt's own live
      // chunks all precede it, so a retry that follows keeps its own chunks.
      const turn = event.data.turn
      const step = event.data.step
      host.replaceEntries(entries => entries.filter(entry => !(
        entry.type === 'live'
        && entry.event.data.turn === turn
        && entry.event.data.step === step
      )))
    }
    host.appendEntry({ type: 'event', event })
    if (event.type === 'tool/call' && event.data.name === 'todo_write') {
      // The list is complete once the call is recorded; paint it without waiting
      // for the stream cadence, which can back off while the turn is busy.
      todoCalls.add(event.data.callId)
      host.scheduleTranscriptNow()
    }
    if ((event.type as string) === 'todo/write') {
      // The tool's own event carries the authoritative whole list, so the strip
      // and the card update together at the write instead of a later paced frame.
      host.syncTodo((event.data as { readonly todos?: unknown }).todos)
      host.scheduleTranscriptNow()
    }
    if (String(event.type) === 'tool/ptc-dispatch-start' || String(event.type) === 'tool/ptc-dispatch') {
      // A program's sub-call is not a `tool/call`: the card that lists it changes
      // at both endpoints, and the paced frame can trail a busy stream by
      // hundreds of milliseconds.
      if ((event.data as { readonly name?: unknown }).name === 'todo_write') host.scheduleTranscriptNow()
    }
    if (event.type === 'tool/result' && todoCalls.size > 0) {
      const callId = (event.data as { readonly message?: { readonly source?: { readonly callId?: unknown } } }).message?.source?.callId
      if (typeof callId === 'string' && todoCalls.delete(callId)) {
        host.scheduleTranscriptNow()
      }
    }
    if ((event.type as string) === 'workspace/changes') {
      const changes = host.host.get('workspaceChanges') as ChangesService | undefined
      const summary = changes?.summary(session.id, Number(event.seq))
      if (summary !== undefined) host.notice(formatChangesSummary(summary))
    }
    if ((event.type as string) === 'deliverables/presented') {
      const data = event.data as { readonly turn: number; readonly files: readonly PresentedFileView[] }
      host.notice(formatDeliverables([{ turn: data.turn, files: data.files }]))
    }
    if ((event.type as string) === 'session/title') host.renderStatus()
    if ((event.type as string) === 'llm/retry') {
      const data = event.data as {
        readonly retry?: unknown
        readonly maxRetries?: unknown
        readonly failure?: { readonly code?: unknown }
      }
      host.retryScheduled({
        retry: typeof data.retry === 'number' ? data.retry : 0,
        maxRetries: typeof data.maxRetries === 'number' ? data.maxRetries : 0,
        code: typeof data.failure?.code === 'string' ? data.failure.code : 'ERROR',
      })
    }
    if (event.type === 'turn/start') host.beginWait()
    if (event.type === 'turn/end') {
      todoCalls.clear()
      host.endWait(event.data.reason)
    }
    host.scheduleTranscript()
    if (projections === undefined || event.type === 'turn/start' || event.type === 'turn/end') host.renderStatus()
    // The projection clears its list at turn/start; re-reading both boundaries keeps the
    // fixed strip from outliving the turn it described.
    if (event.type === 'turn/start' || event.type === 'turn/end') host.syncTodo()
  }))

  own(host.host.on('agent/assistant-stream', ({ agent, frame }) => {
    if (agent.id !== host.sessionId()) return
    if (frame.type === 'start') {
      host.beginAttempt(String(frame.attemptId), frame.turn, frame.step)
      host.beginWait()
      return
    }
    if (frame.type === 'end') {
      host.endAttempt(String(frame.attemptId))
      return
    }
    const position = host.attemptPosition(String(frame.attemptId)) ?? { turn: 0, step: 0 }
    host.appendEntry({
      type: 'live',
      event: {
        type: 'assistant/live-chunk',
        seq: host.nextLiveSeq(),
        time: frame.time,
        data: {
          attemptId: String(frame.attemptId),
          turn: position.turn,
          step: position.step,
          chunk: frame.chunk,
        },
      },
    })
    host.scheduleTranscript()
  }))

  own(host.host.on('agent/status', ({ agent }) => {
    if (agent.id === host.sessionId()) host.renderStatus()
  }))

  return () => {
    for (const dispose of timers) dispose()
  }
}

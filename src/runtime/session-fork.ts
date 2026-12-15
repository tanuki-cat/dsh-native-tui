/**
 * Fork-title naming: a child keeps its source conversation's title unless a
 * numbered suffix distinguishes the two durable titles.
 *
 * @module dsh-native-tui/runtime/session-fork
 */

/** Increment a trailing ASCII or full-width parenthesised fork number. */
function incrementedTitle(title: string): string {
  const ascii = /^(.*?)\((\d+)\)$/u.exec(title)
  if (ascii?.[1] !== undefined && ascii[2] !== undefined) {
    return ascii[1] + '(' + (BigInt(ascii[2]) + 1n).toString() + ')'
  }
  const fullWidth = /^(.*?)（(\d+)）$/u.exec(title)
  if (fullWidth?.[1] !== undefined && fullWidth[2] !== undefined) {
    return fullWidth[1] + '（' + (BigInt(fullWidth[2]) + 1n).toString() + '）'
  }
  return title + ' (1)'
}

/**
 * Give a forked session a title that no durable session title already uses.
 * @param title - the source session's accepted title.
 * @param taken - durable titles known from the session store.
 * @returns the first unused numbered variant.
 */
export function nextForkTitle(title: string, taken: ReadonlySet<string>): string {
  let candidate = incrementedTitle(title)
  while (taken.has(candidate)) candidate = incrementedTitle(candidate)
  return candidate
}

/** The narrow event shape the default fork-boundary scan reads. */
export interface ForkBoundaryEvent {
  readonly seq: number
  readonly type: string
  readonly surfaceOp?: 'append' | { readonly op: 'replace'; readonly startSeq: number; readonly endSeq: number }
}

/**
 * Resolve the default fork boundary the same way SessionController does: the
 * last `turn/end` plus standalone events up to the next turn start, appended
 * user message or inbox splice.
 * @param events - the source Session's contiguous event log.
 * @returns the latest completed-prefix seq, or undefined before any turn ended.
 */
export function latestCompletedPrefixBoundary(events: readonly ForkBoundaryEvent[]): number | undefined {
  const lastTurnEnd = events.findLast(event => event.type === 'turn/end')
  if (lastTurnEnd === undefined) return undefined
  let boundary = lastTurnEnd.seq
  for (const next of events.slice(boundary + 1)) {
    if (next.type === 'turn/start' || (next.type === 'user/message' && next.surfaceOp === 'append')
      || next.type === 'agent/inbox/spliced') break
    boundary = next.seq
  }
  return boundary
}


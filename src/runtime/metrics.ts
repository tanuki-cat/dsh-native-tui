import { assistantStreamFirstTokenTime, lastAssistantStreamChunk, type AssistantStreamRecord } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import { COMPACTION_HEADROOM_TOKENS, COMPACTION_THRESHOLD_RATIO, thresholdTokens } from './compaction-policy.js'

/** Public context-pressure view from the Host projection snapshot. */
export interface ContextPressureState {
  readonly contextWindow?: unknown
  readonly pressureTokens?: unknown
  readonly projectedTokens?: unknown
}

/** Read the routed capacity; an absent or invalid capacity is unknown. */
export function contextWindowTokens(state: ContextPressureState | undefined): number | undefined {
  const window = state?.contextWindow
  return typeof window === 'number' && Number.isFinite(window) && window > 0 ? Math.round(window) : undefined
}

/** Use Host-priced occupancy, falling back to its last provider sample. */
export function projectedContextTokens(state: ContextPressureState | undefined): number | undefined {
  const tokens = state?.projectedTokens ?? state?.pressureTokens
  return typeof tokens === 'number' && Number.isFinite(tokens) ? Math.max(0, Math.round(tokens)) : undefined
}

/** Public, flattened composition view from the Host projection snapshot. */
export interface ContextBreakdownState {
  readonly systemTokens?: unknown
  readonly toolsTokens?: unknown
  readonly messageTokens?: unknown
}

/** Heuristic composition of the next request's context, in estimator tokens. */
export interface ContextBreakdown {
  readonly systemTokens: number
  readonly toolsTokens: number
  readonly messageTokens: number
  /**
   * Set when the projection's own figures could not be trusted and the buckets
   * were rebuilt: why, for the report to state.
   */
  readonly rebuilt?: 'out-of-scale'
}

/**
 * One bucket's share of the heuristic total, in tenths of a percent.
 *
 * Integer tenths rather than whole percent because a real composition is
 * lopsided: a 628-token tool schema against a 51K system prompt is 1.2%, and
 * rounding to whole percent would print 0% next to a bucket that visibly owns a
 * bar segment. The three figures always sum to 1000, so the printed column adds
 * up to exactly 100.0%.
 */
export interface ContextCompositionShares {
  readonly system: number
  readonly tools: number
  readonly messages: number
}

function asTokens(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0
}

/**
 * Read the token meter's heuristic composition from its public projection view.
 *
 * These three figures use the meter's fixed density estimate, so they will not
 * sum to the provider-anchored occupancy: the estimator underprices CJK text and
 * JSON schemas, which is exactly the error anchoring keeps out of the total.
 * Present them as a composition of the surface, never as the occupancy itself.
 * @param state - the `contextBreakdown` state, or undefined when unregistered.
 * @returns the three buckets, or undefined when the projection is unmounted.
 */
export function contextBreakdown(state: ContextBreakdownState | undefined): ContextBreakdown | undefined {
  if (state === undefined || state === null || typeof state !== 'object') return undefined
  const counts = state
  return {
    systemTokens: asTokens(counts?.systemTokens),
    toolsTokens: asTokens(counts?.toolsTokens),
    messageTokens: asTokens(counts?.messageTokens),
  }
}

/**
 * Rebase a composition onto the provider's own prompt count.
 *
 * The projection prices the surface with a fixed 4-chars-per-token estimate and
 * counts every retained node, including `reasoning` blocks. Measured against a
 * real session those two choices compound badly: reasoning is priced at ~42% of
 * the surface but is only replayed to the provider when it carries a
 * `thinkingSignature`, and this profile's blocks carry none — so the estimate
 * drifts away from the occupancy instead of tracking it, and a single bucket ends
 * up larger than the total the provider billed.
 *
 * Two corrections keep the parts inside the whole:
 * 1. `unreplayedTokens` comes off `messageTokens`, because the request never
 *    carries that reasoning. Subtracting an absolute figure keeps the numerator
 *    and the denominator priced by the same estimator; only the reasoning leaves
 *    the bucket — the rest of the messages still enter the request, so weighting
 *    the whole bucket would collapse every remaining token into the system prompt.
 * 2. The remainder is scaled so the buckets sum to `occupancyTokens`, which
 *    preserves the estimator's `proportions` while giving them the provider's
 *    magnitude. Proportions are what the panel is for; the absolute figure is
 *    the occupancy line's job.
 * @param breakdown - buckets as the projection priced them.
 * @param occupancyTokens - provider-anchored occupancy to rebase onto.
 * @param unreplayedTokens - heuristic tokens of reasoning the request drops.
 * @returns rebucketed figures summing to the occupancy, or undefined to keep the
 *   projection's own figures when there is nothing to rebase onto.
 */
export function rebaseComposition(
  breakdown: ContextBreakdown,
  occupancyTokens: number | undefined,
  unreplayedTokens = 0,
): ContextBreakdown | undefined {
  if (occupancyTokens === undefined || !Number.isFinite(occupancyTokens) || occupancyTokens <= 0) return undefined
  const unreplayed = Number.isFinite(unreplayedTokens) ? Math.max(0, unreplayedTokens) : 0
  const weights = [
    breakdown.systemTokens,
    breakdown.toolsTokens,
    Math.max(0, breakdown.messageTokens - unreplayed),
  ]
  const total = weights.reduce((sum, value) => sum + value, 0)
  if (total <= 0) return undefined
  // Largest-remainder apportionment onto the anchored total keeps the integer
  // buckets summing to exactly the occupancy, with no rounding drift.
  const exact = weights.map(weight => weight / total * occupancyTokens)
  const units = exact.map(value => Math.floor(value))
  let remaining = Math.round(occupancyTokens) - units.reduce((sum, value) => sum + value, 0)
  const byRemainder = exact
    .map((value, index) => ({ index, remainder: value - (units[index] ?? 0) }))
    .sort((left, right) => right.remainder - left.remainder || left.index - right.index)
  for (const entry of byRemainder) {
    if (remaining <= 0) break
    units[entry.index] = (units[entry.index] ?? 0) + 1
    remaining -= 1
  }
  return {
    systemTokens: units[0] ?? 0,
    toolsTokens: units[1] ?? 0,
    messageTokens: units[2] ?? 0,
    rebuilt: 'out-of-scale',
  }
}

/**
 * Split a total into integer units that sum to it, proportional to the weights.
 *
 * Largest-remainder apportionment: floor everything, then spend the leftover
 * units on the largest fractional parts (ties by bucket order). Rounding each
 * bucket on its own would let a three-way split read 33.3/33.3/33.3 or 100.0/0/
 * 0, and the printed column would then contradict the bar drawn beside it.
 * @param weights - non-negative bucket sizes.
 * @param total - units to apportion.
 * @returns one unit count per bucket, summing to `total` whenever `total` allows.
 */
function apportion(weights: readonly number[], total: number): number[] {
  const sum = weights.reduce((acc, weight) => acc + weight, 0)
  if (sum <= 0 || total <= 0) return weights.map(() => 0)
  const exact = weights.map(weight => weight / sum * total)
  const units = exact.map(value => Math.floor(value))
  let remaining = total - units.reduce((acc, value) => acc + value, 0)
  const byRemainder = exact
    .map((value, index) => ({ index, remainder: value - (units[index] ?? 0) }))
    .sort((left, right) => right.remainder - left.remainder || left.index - right.index)
  for (const entry of byRemainder) {
    if (remaining <= 0) break
    units[entry.index] = (units[entry.index] ?? 0) + 1
    remaining -= 1
  }
  return units
}

/**
 * Share of each composition bucket, in tenths of a percent summing to 1000.
 * @param breakdown - heuristic composition.
 * @returns per-bucket tenths; all zero for an empty composition.
 */
export function contextCompositionShares(breakdown: ContextBreakdown): ContextCompositionShares {
  const [system = 0, tools = 0, messages = 0] = apportion(
    [breakdown.systemTokens, breakdown.toolsTokens, breakdown.messageTokens],
    1_000,
  )
  return { system, tools, messages }
}

/**
 * Render one share as `82.4%`.
 * @param tenths - tenths of a percent from {@link contextCompositionShares}.
 * @returns the percentage with one decimal, which keeps 0.1 distinct from 0.
 */
export function formatSharePercent(tenths: number): string {
  const whole = Math.floor(tenths / 10)
  return String(whole) + '.' + String(tenths % 10) + '%'
}

/** Context occupancy next to the compaction trigger, all as shares of the window. */
export interface ContextPressure {
  /** Estimated model-visible tokens (surface + tools + system prompt). */
  readonly estimateTokens: number
  /** Estimated tokens that trigger automatic compaction. */
  readonly thresholdTokens: number
  /** Share of the model window already used, clamped to 0-100. */
  readonly percent: number
  /** Share of the model window at which automatic compaction fires. */
  readonly compactPercent: number
}

/**
 * Token budget for one routed model, as the automatic compactor prices it.
 * @param contextWindow - the model's declared capacity.
 * @param reservedCompletionTokens - output tokens one request reserves.
 * @returns the estimate at which compaction runs.
 */
export function compactionThresholdTokens(contextWindow: number, reservedCompletionTokens = 0): number {
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) return 0
  const threshold = thresholdTokens(contextWindow, Math.max(0, Math.floor(reservedCompletionTokens)), COMPACTION_THRESHOLD_RATIO, COMPACTION_HEADROOM_TOKENS)
  // A reserve that leaves no pressure budget is a misconfiguration the compactor
  // rejects outright; report the nominal ratio rather than a 1-token threshold.
  return threshold > 0 ? threshold : Math.max(1, Math.floor(contextWindow * COMPACTION_THRESHOLD_RATIO))
}

/**
 * Price one context against the automatic compaction point.
 * @param contextWindow - the model's declared capacity.
 * @param reservedCompletionTokens - output tokens one request reserves.
 * @param estimateTokens - estimated model-visible tokens right now.
 * @returns the estimate, its threshold, and the share used.
 */
export function contextPressure(
  contextWindow: number,
  reservedCompletionTokens: number,
  estimateTokens: number,
): ContextPressure | undefined {
  const thresholdTokens = compactionThresholdTokens(contextWindow, reservedCompletionTokens)
  if (thresholdTokens <= 0) return undefined
  const estimate = Math.max(0, Math.round(estimateTokens))
  return {
    estimateTokens: estimate,
    thresholdTokens,
    percent: Math.round(Math.min(1, estimate / contextWindow) * 100),
    compactPercent: Math.min(100, Math.round(thresholdTokens / contextWindow * 100)),
  }
}

/** Whole-session counters published by the official session-stats projection. */
export interface SessionStats {
  readonly turns: number
  readonly steps: number
  readonly decodeMs: number
  readonly decodeTokens: number
}

export type CompactionReading =
  | { readonly state: 'known'; readonly route: string; readonly tokens: number; readonly window: number; readonly percent: number; readonly configuredPercent?: number }
  | { readonly state: 'disabled' | 'unknown'; readonly route?: string }

/** Metrics rendered in the terminal status line. */
export interface SessionMetrics {
  readonly turns: number
  readonly steps: number
  readonly tokensPerSecond?: number
  readonly totalTokens: number
  /**
   * Prompt-side tokens the session billed: input, cache reads and cache writes.
   * The status row prints this half beside {@link outputTokens}, so the split
   * between what was sent and what was received stays visible.
   */
  readonly promptTokens: number
  /** Output tokens the session generated. */
  readonly outputTokens: number
  /**
   * Cache-hit share of prompt-side input, formatted as the Web chat formats it;
   * absent when the session billed no prompt input.
   */
  readonly cacheHit?: string
  /** Share of the model window already used, matching the Web context meter. */
  readonly contextPercent?: number
  /** Estimated model-visible tokens the percentage was computed from. */
  readonly contextEstimateTokens?: number
  /** Model window the percentage divides by. */
  readonly contextWindowTokens?: number
  /** Share of the window at which automatic compaction fires. */
  readonly contextCompactPercent?: number
  readonly compaction?: CompactionReading
}

/**
 * The token meter's context reading, taken from the host `contextPressure`
 * projection.
 *
 * Passing the reading at all means the meter is mounted, so the meter owns the
 * context segment: before a provider reports usage there is nothing to price,
 * and the figures stay unknown instead of falling back to the log — the same
 * reason the Web meter renders nothing until a sample exists. Compositions
 * without the meter omit the argument, and the durable log's last prompt stands
 * in as the only estimate available.
 */
export interface ContextMeterReading {
  /** Estimated model-visible tokens the next request pays; absent before the first provider sample. */
  readonly tokens?: number
  /** Output tokens one request reserves, which the compactor deducts from its budget. */
  readonly reservedTokens?: number
}

function usageNumber(usage: Record<string, unknown>, key: string): number {
  const value = usage[key]
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

/** Narrow one provider usage record, or undefined when the settlement carries none. */
function asUsage(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : undefined
}

/**
 * Provider usage one durable settlement reports. Mirrors `usageOf` in
 * `@deepseek-ai/dsh-token-meter` (`usage-projection.js`): a message's own
 * `usage` first, then the last streamed chunk, because an interrupted attempt is
 * billed through its stream and would otherwise be dropped from both the total
 * and the cache share.
 * @param event - one durable Session event.
 * @returns the usage record, or undefined when this event reports none.
 */
function usageOf(event: SessionEvent): Record<string, unknown> | undefined {
  if (event.type === 'assistant/message') {
    return asUsage(event.data.usage) ?? streamUsage(event.data.stream)
  }
  if (event.type === 'assistant/attempt') return streamUsage(event.data.stream)
  return undefined
}

/** Usage carried by the last `usage` chunk of one compact settlement stream. */
function streamUsage(stream: readonly AssistantStreamRecord[] | undefined): Record<string, unknown> | undefined {
  if (!Array.isArray(stream)) return undefined
  return asUsage(lastAssistantStreamChunk(stream, 'usage')?.usage)
}

/** One settlement's disjoint provider buckets. */
interface UsageBuckets {
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
}

/** Round one cache-read ratio to exact percentage units, with positive ties rounded up. */
function roundedPercentUnits(cacheReadTokens: number, denominator: number, decimalPlaces: number): number {
  const scale = (decimalPlaces === 0 ? 1 : 10) * 100
  const doubledScale = scale * 2
  const denominatorQuotient = Math.floor(denominator / doubledScale)
  const denominatorRemainder = denominator % doubledScale
  let lower = 0
  let upper = scale
  while (lower < upper) {
    const candidate = Math.floor((lower + upper + 1) / 2)
    const factor = candidate * 2 - 1
    if (cacheReadTokens >= factor * denominatorQuotient + Math.ceil(factor * denominatorRemainder / doubledScale)) lower = candidate
    else upper = candidate - 1
  }
  return lower
}

/** Render exact percentage units at the requested precision. */
function displayPercentUnits(units: number, decimalPlaces: number): string {
  if (decimalPlaces === 0) return String(units)
  const whole = Math.floor(units / 10)
  const tenths = units % 10
  return tenths === 0 ? String(whole) : whole + '.' + String(tenths)
}

/**
 * Cache-hit share of prompt-side input, formatted as the Web chat formats it.
 *
 * A partial hit is never rounded up to 100: when ordinary precision would claim
 * a complete hit, the figure carries just enough extra precision to stay below
 * the true share (99.8, 99.99, …). Ported verbatim from `formatCacheHitPercent`
 * with its `roundedPercentUnits`/`displayPercentUnits` helpers in
 * `@deepseek-ai/dsh-client-ui-chat` (the Web stats pill) so both surfaces print
 * one number; keep the two in step when either moves. Callers that need
 * arithmetic use the raw counters instead.
 * @param cacheReadTokens - prompt tokens served from cache.
 * @param promptTokens - prompt-side tokens the session billed.
 * @param decimalPlaces - ordinary ratio precision; 0 everywhere the pill is drawn.
 * @returns the percentage text without its sign, or undefined with no prompt input.
 */
export function formatCacheHitPercent(cacheReadTokens: number, promptTokens: number, decimalPlaces = 0): string | undefined {
  if (promptTokens === 0) return undefined
  const missedInputTokens = promptTokens - cacheReadTokens
  if (missedInputTokens === 0) return '100'
  const roundedUnits = roundedPercentUnits(cacheReadTokens, promptTokens, decimalPlaces)
  if (roundedUnits < (decimalPlaces === 0 ? 100 : 1_000)) return displayPercentUnits(roundedUnits, decimalPlaces)
  let distinguishingPlaces = 1
  let scaledDoubleGap = missedInputTokens * 200
  const denominatorTens = Math.floor(promptTokens / 10)
  while (scaledDoubleGap <= denominatorTens) {
    scaledDoubleGap *= 10
    distinguishingPlaces += 1
  }
  const denominatorOnes = promptTokens % 10
  let roundedLoss = 5
  for (let loss = 1; loss < 5; loss += 1) {
    const factor = loss * 2 + 1
    const threshold = factor * denominatorTens + Math.floor(factor * denominatorOnes / 10)
    if (scaledDoubleGap <= threshold) {
      roundedLoss = loss
      break
    }
  }
  return '99.' + '9'.repeat(distinguishingPlaces - 1) + String(10 - roundedLoss)
}

/** Mutable accumulator behind the status-bar fold. */
interface MetricsFoldState {
  /** Events already folded; a later call resumes here. */
  processed: number
  /** Newest folded event, used to detect that the log was replaced rather than appended. */
  lastEvent: SessionEvent | undefined
  /** Oldest folded event, the second sentinel guarding against a replaced log. */
  firstEvent: SessionEvent | undefined
  /** Whether a `sessionStats` projection supplied turns/steps/decode while folding. */
  hasStats: boolean
  /** Turns counted from the log, used only when no projection is mounted. */
  turns: number
  /** Steps counted from the log, used only when no projection is mounted. */
  steps: number
  /** Cumulative provider usage buckets. */
  buckets: UsageBuckets
  /**
   * Slot of the newest settlement. The token meter lets a later report for the
   * same step replace the earlier one — a settled message replacing its own
   * attempt, or a retried attempt replacing its predecessor — so the fold keeps
   * that slot's buckets to subtract when the replacement arrives.
   */
  settled: { readonly turn: unknown; readonly step: unknown; readonly buckets: UsageBuckets } | undefined
  /** Newest provider prompt sample, which stands in when no meter is mounted. */
  latestPromptTokens: number
  /** Sequence of the newest provider sample, for deciding what a prune can subtract. */
  latestUsageSeq: number | undefined
  /** Event-log decode totals when the sessionStats projection is not mounted. */
  decodeMs: number
  /** Event-log decode token totals when the sessionStats projection is not mounted. */
  decodeTokens: number
  /** Open Host step boundary for the fallback turns/steps/decode fold. */
  openStep: { turn: number; step: number; firstTokenTime: number | null } | null
  /** Turn whose step has already been counted, matching the Host projection. */
  lastTurn: number | null
}

/** Shadow information one compaction event states about the surface it replaced. */
interface CompactionShadow {
  readonly shadowedSeqs?: unknown
  readonly shadowedRange?: { readonly end?: unknown }
}

/** Durable seqs one compaction event lists as shadowed, in surface order. */
function shadowedSeqValues(data: CompactionShadow): number[] {
  return Array.isArray(data.shadowedSeqs)
    ? data.shadowedSeqs.filter((seq): seq is number => typeof seq === 'number' && Number.isSafeInteger(seq))
    : []
}

/** Highest shadowed seq. A loop keeps a 100k-node compaction from overflowing the spread stack. */
function highestShadowedSeq(seqs: readonly number[]): number | undefined {
  let highest: number | undefined
  for (const seq of seqs) if (highest === undefined || seq > highest) highest = seq
  return highest
}

/**
 * Surface seqs this session's compactions replaced.
 *
 * A shadowed event stays in the durable log but no longer reaches the provider;
 * consumers pricing the live surface skip these seqs. `shadowedSeqs` is the
 * authoritative set: `shadowedRange` is a surface-position span whose start may
 * be greater than its end after a prior replace, so it cannot stand in.
 * @param events - complete durable Session event log.
 * @returns every shadowed seq across all compaction events.
 */
export function compactionShadowedSeqs(events: readonly SessionEvent[]): ReadonlySet<number> {
  const shadowed = new Set<number>()
  for (const event of events) {
    const type = event.type as string
    if (type !== 'compaction/summary' && type !== 'compaction/prune') continue
    for (const seq of shadowedSeqValues(event.data as CompactionShadow)) shadowed.add(seq)
  }
  return shadowed
}

/**
 * Empty fold state.
 * @returns a state that has processed no events yet.
 */
function createMetricsFoldState(): MetricsFoldState {
  return {
    processed: 0,
    lastEvent: undefined,
    firstEvent: undefined,
    hasStats: false,
    turns: 0,
    steps: 0,
    buckets: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    settled: undefined,
    latestPromptTokens: 0,
    latestUsageSeq: undefined,
    decodeMs: 0,
    decodeTokens: 0,
    openStep: null,
    lastTurn: null,
  }
}

/**
 * Fold the events a state has not seen yet.
 *
 * The fold is append-only: one settlement adds its own usage record and may
 * replace an earlier report for the same step, so only the suffix beyond
 * {@link MetricsFoldState.processed} has to be read on a status repaint.
 * @param state - accumulator extended in place.
 * @param events - complete durable Session event log.
 * @param hasStats - whether turns/steps/decode come from the projection.
 */
function foldEvents(state: MetricsFoldState, events: readonly SessionEvent[], hasStats: boolean): void {
  state.hasStats = hasStats
  for (let index = state.processed; index < events.length; index += 1) {
    const event = events[index]!
    if (!hasStats && event.type === 'step/start') {
      state.openStep = { turn: event.data.turn, step: event.data.step, firstTokenTime: null }
    }
    if (!hasStats && event.type === 'assistant/attempt') {
      const open = state.openStep
      if (open !== null && open.turn === event.data.turn && open.step === event.data.step
        && open.firstTokenTime === null && Array.isArray(event.data.stream)) {
        open.firstTokenTime = assistantStreamFirstTokenTime(event.data.stream) ?? null
      }
    }
    if (!hasStats && event.type === 'step/end') {
      state.steps += 1
      if (state.lastTurn !== event.data.turn) state.turns += 1
      state.lastTurn = event.data.turn
      state.openStep = null
    }
    if ((event.type as string) === 'compaction/summary' || (event.type as string) === 'compaction/prune') {
      // Only shadowed events that were already in the latest provider sample
      // can be subtracted from that sample. A tool result created after the
      // sample was never priced there; subtracting it would understate context.
      const data = event.data as {
        readonly shadowedTokenCount?: unknown
        readonly shadowedSeqs?: unknown
        readonly shadowedRange?: { readonly end?: unknown }
      }
      const shadowedSeqs = shadowedSeqValues(data)
      const shadowedEnd = highestShadowedSeq(shadowedSeqs)
        ?? (typeof data.shadowedRange?.end === 'number' ? data.shadowedRange.end : undefined)
      const shadowed = data.shadowedTokenCount
      if (state.latestUsageSeq !== undefined && shadowedEnd !== undefined && shadowedEnd <= state.latestUsageSeq
        && typeof shadowed === 'number' && Number.isFinite(shadowed) && shadowed > 0) {
        state.latestPromptTokens = Math.max(0, state.latestPromptTokens - shadowed)
      }
      continue
    }
    if ((event.type as string) === 'llm/retry-started') {
      const retry = event.data as { readonly turn?: unknown; readonly step?: unknown }
      if (state.settled !== undefined && state.settled.turn === retry.turn && state.settled.step === retry.step) state.settled = undefined
      continue
    }
    const usage = usageOf(event)
    if (usage === undefined) continue
    if (!hasStats && event.type === 'assistant/message') {
      const open = state.openStep
      const slot = event.data as { readonly turn?: unknown; readonly step?: unknown }
      if (open !== null && open.turn === slot.turn && open.step === slot.step) {
        const first = open.firstTokenTime
          ?? (Array.isArray(event.data.stream) ? assistantStreamFirstTokenTime(event.data.stream) ?? null : null)
        const messageUsage = asUsage((event.data as { readonly usage?: unknown }).usage)
        const output = messageUsage?.outputTokens
        if (first !== null && typeof output === 'number' && Number.isFinite(output) && output >= 0) {
          state.decodeMs += Math.max(0, event.time - first)
          state.decodeTokens += output
        }
        state.openStep = null
      }
    }
    const next: UsageBuckets = {
      input: usageNumber(usage, 'inputTokens'),
      output: usageNumber(usage, 'outputTokens'),
      cacheRead: usageNumber(usage, 'cacheReadTokens'),
      cacheWrite: usageNumber(usage, 'cacheWriteTokens'),
    }
    const slot = event.data as { readonly turn?: unknown; readonly step?: unknown }
    if (state.settled !== undefined && state.settled.turn === slot.turn && state.settled.step === slot.step) {
      const prior = state.settled.buckets
      state.buckets = {
        input: state.buckets.input - prior.input,
        output: state.buckets.output - prior.output,
        cacheRead: state.buckets.cacheRead - prior.cacheRead,
        cacheWrite: state.buckets.cacheWrite - prior.cacheWrite,
      }
    }
    state.buckets = {
      input: state.buckets.input + next.input,
      output: state.buckets.output + next.output,
      cacheRead: state.buckets.cacheRead + next.cacheRead,
      cacheWrite: state.buckets.cacheWrite + next.cacheWrite,
    }
    state.settled = { turn: slot.turn, step: slot.step, buckets: next }
    // The newest sample is the log's stand-in estimate, whatever slot it reports.
    state.latestPromptTokens = next.input + next.cacheRead + next.cacheWrite
    const sampleSeq = Number(event.seq)
    if (Number.isSafeInteger(sampleSeq)) state.latestUsageSeq = sampleSeq
  }
  state.processed = events.length
  state.lastEvent = events.length === 0 ? undefined : events[events.length - 1]
  state.firstEvent = events.length === 0 ? undefined : events[0]
}

/**
 * Turn one folded state plus the projection readings into the status-bar view.
 * @param state - folded event log.
 * @param stats - optional whole-session sessionStats projection.
 * @param contextWindow - selected model context capacity, when known.
 * @param meter - the token meter's reading when that service is mounted.
 * @returns cumulative token/cache figures and context pressure.
 */
function finalizeMetrics(
  state: MetricsFoldState,
  stats: SessionStats | undefined,
  contextWindow: number | undefined,
  meter: ContextMeterReading | undefined,
  compaction: CompactionReading | undefined,
): SessionMetrics {
  const buckets = state.buckets
  const promptTokens = buckets.input + buckets.cacheRead + buckets.cacheWrite
  // The Web usage pill sums the four disjoint buckets, so a provider's own
  // total never enters the figure.
  const totalTokens = promptTokens + buckets.output
  const cacheHit = formatCacheHitPercent(buckets.cacheRead, promptTokens)
  const decodeMs = stats?.decodeMs ?? state.decodeMs
  const decodeTokens = stats?.decodeTokens ?? state.decodeTokens
  const tokensPerSecond = decodeMs > 0 && decodeTokens > 0
    ? decodeTokens / (decodeMs / 1000)
    : undefined
  // The compactor prices the surface the meter estimates, so a mounted meter
  // owns the figure — including its silence before the first provider sample.
  // Only a composition without the meter falls back to the log's last prompt,
  // which lags the surface the compactor prices.
  const estimateTokens = meter === undefined ? state.latestPromptTokens : meter.tokens
  const pressure = contextWindow === undefined || estimateTokens === undefined
    ? undefined : contextPressure(contextWindow, meter?.reservedTokens ?? 0, estimateTokens)
  const compactPercent = compaction === undefined ? pressure?.compactPercent
    : compaction.state === 'known' ? compaction.percent : undefined
  return {
    turns: stats?.turns ?? state.turns,
    steps: stats?.steps ?? state.steps,
    ...(tokensPerSecond === undefined ? {} : { tokensPerSecond }),
    totalTokens,
    promptTokens,
    outputTokens: buckets.output,
    ...(cacheHit === undefined ? {} : { cacheHit }),
    ...(pressure === undefined ? {} : {
      contextPercent: pressure.percent,
      contextEstimateTokens: pressure.estimateTokens,
      contextWindowTokens: contextWindow,
    }),
    ...(compactPercent === undefined ? {} : { contextCompactPercent: compactPercent }),
    ...(compaction === undefined ? {} : { compaction }),
  }
}

/**
 * Fold provider usage records and official stats into status-bar metrics.
 * Turns/steps come from session-stats when present; the event fallback keeps
 * the line useful in compositions without that projection.
 * @param events - complete durable Session event log.
 * @param stats - optional whole-session sessionStats projection.
 * @param contextWindow - selected model context capacity, when known.
 * @param meter - the token meter's reading when that service is mounted;
 *   without it the latest provider prompt stands in, which lags the surface
 *   the compactor prices.
 * @returns cumulative token/cache figures and context pressure.
 */
export function collectSessionMetrics(
  events: readonly SessionEvent[],
  stats?: SessionStats,
  contextWindow?: number,
  meter?: ContextMeterReading,
  compaction?: CompactionReading,
): SessionMetrics {
  const state = createMetricsFoldState()
  foldEvents(state, events, stats !== undefined)
  return finalizeMetrics(state, stats, contextWindow, meter, compaction)
}

function sameCompaction(left: CompactionReading | undefined, right: CompactionReading | undefined): boolean {
  return left?.state === right?.state && left?.route === right?.route
    && (left?.state !== 'known' || right?.state === 'known' && left.tokens === right.tokens
      && left.window === right.window && left.percent === right.percent && left.configuredPercent === right.configuredPercent)
}

/**
 * Memoizing wrapper around {@link collectSessionMetrics}.
 *
 * The status row repaints on every durable Session event while the fold is
 * linear in the whole log, so a long session used to refold thousands of events
 * for each settlement. The Host hands out one frozen event snapshot per log
 * length, so an appended log is the previous array plus a suffix: the fold
 * keeps its accumulated state and reads only the events it has not seen.
 *
 * The projection, the window and the meter are applied when the result is
 * finalized rather than while folding, so a new provider sample or a context
 * window resolution costs no log scan at all.
 * @returns a fold that resumes from the events it already read.
 */
export function createSessionMetricsMemo(): (
  events: readonly SessionEvent[],
  stats?: SessionStats,
  contextWindow?: number,
  meter?: ContextMeterReading,
  compaction?: CompactionReading,
) => SessionMetrics {
  let state = createMetricsFoldState()
  /** Bumped whenever the fold consumes events, so an unchanged reading keeps its identity. */
  let foldVersion = 0
  let last: {
    readonly foldVersion: number
    readonly hasStats: boolean
    readonly turns: number | undefined
    readonly steps: number | undefined
    readonly decodeMs: number | undefined
    readonly decodeTokens: number | undefined
    readonly contextWindow: number | undefined
    readonly tokens: number | undefined
    readonly reserved: number | undefined
    readonly compaction: CompactionReading | undefined
    readonly metrics: SessionMetrics
  } | undefined
  return (events, stats, contextWindow, meter, compaction) => {
    const hasStats = stats !== undefined
    // A replaced or truncated log, or a projection appearing/disappearing,
    // changes what the fold would count, so it has to start over. The Host only
    // ever appends, so two sentinels are enough to prove the prefix is the one
    // already folded; verifying the whole prefix would cost the scan this
    // avoids.
    const resumable = state.hasStats === hasStats
      && state.processed <= events.length
      && (state.processed === 0
        || events[state.processed - 1] === state.lastEvent && events[0] === state.firstEvent)
    if (!resumable) state = createMetricsFoldState()
    const processed = state.processed
    foldEvents(state, events, hasStats)
    if (state.processed !== processed) foldVersion += 1
    const tokens = meter?.tokens
    const reserved = meter?.reservedTokens
    if (last !== undefined
      && last.foldVersion === foldVersion
      && last.hasStats === hasStats
      && last.turns === stats?.turns
      && last.steps === stats?.steps
      && last.decodeMs === stats?.decodeMs
      && last.decodeTokens === stats?.decodeTokens
      && last.contextWindow === contextWindow
      && last.tokens === tokens
      && last.reserved === reserved && sameCompaction(last.compaction, compaction)) {
      return last.metrics
    }
    const metrics = finalizeMetrics(state, stats, contextWindow, meter, compaction)
    last = {
      foldVersion,
      hasStats,
      turns: stats?.turns,
      steps: stats?.steps,
      decodeMs: stats?.decodeMs,
      decodeTokens: stats?.decodeTokens,
      contextWindow,
      tokens,
      reserved,
      compaction,
      metrics,
    }
    return metrics
  }
}

/**
 * Compact token count used in the status bar, matching `formatTokens` in
 * `@deepseek-ai/dsh-client-ui-chat`: one decimal below 100 units, whole numbers
 * from there up, and no unit above millions (a billion tokens reads as 1200M).
 */
export function formatTokenCount(value: number): string {
  const scaled = (candidate: number): string => candidate >= 100
    ? String(Math.round(candidate))
    : String(Math.round(candidate * 10) / 10)
  if (value >= 1_000_000) return scaled(value / 1_000_000) + 'M'
  if (value >= 1_000) return scaled(value / 1_000) + 'K'
  return String(value)
}

/**
 * Render the context segment: the Web meter's share of the window, followed by
 * the estimated figure and the window it divides by, then the compaction
 * trigger point. Keeping the percentage identical across surfaces matters more
 * than folding the trigger into it, and stating the trigger avoids implying it
 * sits at 100%.
 */
function formatContext(metrics: SessionMetrics): string {
  if (metrics.contextPercent === undefined) return 'ctx —'
  const estimate = metrics.contextEstimateTokens
  const window = metrics.contextWindowTokens
  const compact = metrics.contextCompactPercent
  if (estimate === undefined || window === undefined) return 'ctx ' + String(metrics.contextPercent) + '%'
  const trigger = compact === undefined ? '' : ' · compact at ' + String(Math.round(compact * 100) / 100) + '%'
  return 'ctx ' + String(metrics.contextPercent) + '%  (~'
    + formatTokenCount(estimate) + ' / ' + formatTokenCount(window) + trigger + ')'
}

/**
 * Occupancy text for the status row: the share, then the estimate over the
 * window it divides by.
 *
 * The compact form names the same figures without their labels. It is what a
 * narrow row falls back to before the field is dropped entirely, so a window
 * that still has room for a few columns keeps saying what the percentage is a
 * percentage of.
 * @param metrics - folded session metrics.
 * @returns the full and compact labels, or undefined with no measured share.
 */
export function formatContextSegment(metrics: SessionMetrics): { readonly text: string; readonly compact: string } | undefined {
  const percent = metrics.contextPercent
  if (percent === undefined) return undefined
  const estimate = metrics.contextEstimateTokens
  const window = metrics.contextWindowTokens
  if (estimate === undefined || window === undefined) {
    return { text: 'Context ' + String(percent) + '%', compact: String(percent) + '%' }
  }
  const figures = ' (' + formatTokenCount(estimate) + '/' + formatTokenCount(window) + ')'
  return { text: 'Context ' + String(percent) + '%' + figures, compact: String(percent) + '%' + figures }
}

/**
 * Prompt and output tokens as one segment, each half only when it was billed.
 * @param metrics - folded session metrics.
 * @returns the `↑prompt ↓output` label, or undefined when nothing was billed.
 */
export function formatTokenSplit(metrics: SessionMetrics): string | undefined {
  const prompt = metrics.promptTokens
  const output = metrics.outputTokens
  const parts: string[] = []
  if (prompt !== undefined && prompt > 0) parts.push('↑' + formatTokenCount(prompt))
  if (output !== undefined && output > 0) parts.push('↓' + formatTokenCount(output))
  return parts.length === 0 ? undefined : parts.join(' ')
}

/** One composition bucket as `/context` prints it. */
export interface ContextBreakdownRow {
  /** Which bucket this row is, for the palette's per-bucket color role. */
  readonly bucket: 'system' | 'tools' | 'messages'
  /** Legend label, matching the Web meter's panel rows. */
  readonly label: string
  /** Bucket glyph: the same cell the bar paints, so the row marks its own segment. */
  readonly glyph: string
  /** Heuristic tokens in this bucket. */
  readonly tokens: number
  /** Tenths of a percent of the heuristic total; the three always sum to 1000. */
  readonly tenths: number
}

/** Heuristic composition plus the shares and bar derived from it. */
export interface ContextComposition {
  /** One row per bucket, in bar-segment order. */
  readonly rows: readonly ContextBreakdownRow[]
  /**
   * Track representing the whole model window, with the used share split by the
   * printed composition shares; empty for an empty surface.
   */
  readonly bar: string
  /** Heuristic tokens across every bucket, as the legend's total line states it. */
  readonly totalTokens: number
  /** Shares the bar and the dot matrix were apportioned from. */
  readonly shares: ContextCompositionShares
}

/** Cells in the bar at the reference width: enough resolution for the composition. */
const BAR_CELLS = 40

/** Floor for a narrow terminal, so the bar still shows the composition shape. */
const BAR_MIN_CELLS = 20

/**
 * The one glyph every filled cell is drawn with.
 *
 * Colour, not shape, separates the buckets — the same choice the Web panel makes
 * with its tinted segments, and the glyph the reference panel paints. Distinct
 * shapes would also work, but a legend row then has to repeat its own shape, and
 * no choice of three block characters reads clearly at one-cell widths on every
 * font.
 */
export const CONTEXT_FILL_GLYPH = '●'

/** Glyph for the part of the window the context has not used. */
export const CONTEXT_FREE_GLYPH = '░'

/**
 * Render the bar the Web panel draws under its headline.
 *
 * The bar spans the MODEL WINDOW, not the composition: only the used share is
 * filled, so its length states the same occupancy percentage the headline
 * prints. Filling the whole width would say "100% used" while the headline said
 * 25%, which is exactly how the Web panel is laid out and how this was misread.
 *
 * Inside the used share the cells are the printed composition shares
 * apportioned, so a segment never contradicts its number. Every bucket with a
 * share is guaranteed a cell, exactly as the Web panel keeps `min-width: 2px` on
 * its segments: at forty cells a 0.2% tool schema rounds to nothing, and its
 * legend row would then point at a colour the bar never shows. That cell comes
 * out of the largest bucket — the only one that can spare it without
 * disappearing — so the used share never grows past the headline percentage.
 * @param shares - tenths-of-a-percent shares from {@link contextCompositionShares}.
 * @param percent - whole-percent occupancy of the window.
 * @param tint - colours one bucket's cells; identity for a plain report.
 * @param cells - track length in cells; defaults to the reference width.
 * @returns one row of block characters; empty for an empty composition.
 */
export function contextCompositionBar(
  shares: ContextCompositionShares,
  percent: number,
  tint: (bucket: 'system' | 'tools' | 'messages') => (text: string) => string = () => (text: string) => text,
  cells: number = BAR_CELLS,
): string {
  const weights = [shares.system, shares.tools, shares.messages]
  if (weights.every(weight => weight <= 0)) return ''
  const span = Math.max(1, Math.floor(Number.isFinite(cells) ? cells : BAR_CELLS))
  const occupancy = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0
  if (occupancy <= 0) return tint('system')(CONTEXT_FREE_GLYPH.repeat(span))
  // A window that any usage at all was measured in must not render as an empty
  // track: one cell is the smallest thing this display can say.
  const filled = Math.min(span, Math.max(1, Math.round(occupancy / 100 * span)))
  const runs = apportion(weights, filled)
  // Give every non-empty bucket at least one cell, taking it from the largest
  // bucket that still has a spare, so no legend row points at a missing colour.
  const present = weights
    .map((weight, index) => ({ index, weight }))
    .filter(entry => entry.weight > 0)
    .sort((left, right) => right.weight - left.weight || left.index - right.index)
  for (const entry of present) {
    if ((runs[entry.index] ?? 0) > 0) continue
    const donor = present.find(candidate => (runs[candidate.index] ?? 0) > 1)
    if (donor === undefined) break
    runs[donor.index] = (runs[donor.index] ?? 0) - 1
    runs[entry.index] = 1
  }
  const segments = runs
    .map((width, index) => (width > 0 ? tint(COMPOSITION_BUCKETS[index] ?? 'system')(CONTEXT_FILL_GLYPH.repeat(width)) : ''))
    .join('')
  // The minimum-cell rule conserves the total, and apportionment itself can only
  // lose a cell to rounding, so the track is measured from the real total.
  const used = Math.max(filled, runs.reduce((sum, value) => sum + value, 0))
  return segments + tint('system')(CONTEXT_FREE_GLYPH.repeat(Math.max(0, span - used)))
}

/**
 * Paint the same composition as a dot matrix instead of one long track.
 *
 * The reference panel draws the window as a block of cells rather than a single
 * line: a 30% occupancy over one row of forty is ten dots, while over a 40x12
 * matrix it is 144, so the composition's proportions are legible instead of
 * implied. Each row is one line of the panel, and the matrix is filled in
 * reading order, so the used share stays a solid block at the top.
 * @param shares - tenths-of-a-percent shares from {@link contextCompositionShares}.
 * @param percent - whole-percent occupancy of the window.
 * @param tint - colours one bucket's cells; identity for a plain report.
 * @param columns - cells per row.
 * @param rows - rows in the matrix.
 * @returns one string per row; empty for an empty composition.
 */
export function contextCompositionGrid(
  shares: ContextCompositionShares,
  percent: number,
  tint: (bucket: 'system' | 'tools' | 'messages') => (text: string) => string = () => (text: string) => text,
  columns: number = BAR_CELLS,
  rows = 1,
): string[] {
  const weights = [shares.system, shares.tools, shares.messages]
  if (weights.every(weight => weight <= 0)) return []
  const span = Math.max(1, Math.floor(Number.isFinite(columns) ? columns : BAR_CELLS))
  const height = Math.max(1, Math.floor(Number.isFinite(rows) ? rows : 1))
  const total = span * height
  const occupancy = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0
  const filled = occupancy <= 0 ? 0 : Math.min(total, Math.max(1, Math.round(occupancy / 100 * total)))
  const runs = apportion(weights, filled)
  // Same minimum-cell rule as the single-row track: a bucket with a share keeps
  // one cell so its legend row never points at a colour the matrix omits.
  const present = weights
    .map((weight, index) => ({ index, weight }))
    .filter(entry => entry.weight > 0)
    .sort((left, right) => right.weight - left.weight || left.index - right.index)
  for (const entry of present) {
    if ((runs[entry.index] ?? 0) > 0) continue
    const donor = present.find(candidate => (runs[candidate.index] ?? 0) > 1)
    if (donor === undefined) break
    runs[donor.index] = (runs[donor.index] ?? 0) - 1
    runs[entry.index] = 1
  }
  // The used share is a contiguous block in bucket order, so each row is the slice
  // of it that starts at this row's offset. Painting per run rather than per cell
  // keeps one escape sequence around a whole run instead of around every glyph.
  const free = tint('system')(CONTEXT_FREE_GLYPH.repeat(span))
  return Array.from({ length: height }, (_unused, row) => {
    const start = row * span
    const end = start + span
    let painted = ''
    let cursor = 0
    for (const [index, width] of runs.entries()) {
      const runStart = cursor
      const runEnd = cursor + width
      cursor = runEnd
      const from = Math.max(start, runStart)
      const to = Math.min(end, runEnd)
      if (to <= from) continue
      const bucket = COMPOSITION_BUCKETS[index] ?? 'system'
      painted += tint(bucket)(CONTEXT_FILL_GLYPH.repeat(to - from))
    }
    const used = Math.max(0, Math.min(span, filled - start))
    const gap = used >= span ? '' : tint('system')(CONTEXT_FREE_GLYPH.repeat(span - used))
    return painted + gap
  })
}

/** Bucket keys, in bar-segment order, matching the palette's per-bucket color role. */
const COMPOSITION_BUCKETS = ['system', 'tools', 'messages'] as const

/** Legend labels, in bar-segment order, worded as the Web meter's panel words them. */
const COMPOSITION_LABELS = ['system prompt', 'tool definitions', 'messages'] as const

/**
 * Turn one composition reading into the legend rows and bar `/context` prints.
 * @param breakdown - heuristic composition from {@link contextBreakdown}.
 * @param percent - whole-percent occupancy of the window, which sets the bar's length.
 * @param tint - colours one bucket's cells; identity for a plain report.
 * @returns the legend rows and the bar; empty rows for an empty surface.
 */
export function contextComposition(
  breakdown: ContextBreakdown,
  percent: number,
  tint?: (bucket: 'system' | 'tools' | 'messages') => (text: string) => string,
  cells: number = BAR_CELLS,
): ContextComposition {
  const values = [breakdown.systemTokens, breakdown.toolsTokens, breakdown.messageTokens]
  const total = values.reduce((sum, value) => sum + value, 0)
  if (total === 0) return { rows: [], bar: '', totalTokens: 0, shares: { system: 0, tools: 0, messages: 0 } }
  const shares = contextCompositionShares(breakdown)
  const percents = [shares.system, shares.tools, shares.messages]
  return {
    rows: values.map((tokens, index) => ({
      bucket: COMPOSITION_BUCKETS[index] ?? 'system',
      label: COMPOSITION_LABELS[index] ?? '',
      glyph: CONTEXT_FILL_GLYPH,
      tokens,
      tenths: percents[index] ?? 0,
    })),
    bar: contextCompositionBar(shares, percent, tint, cells),
    totalTokens: total,
    shares,
  }
}

/**
 * Track length that fits a terminal, so the bar never wraps into a second row.
 *
 * The reference panel draws a fixed forty cells beside its legend. A narrower
 * terminal keeps the bar whole by shortening the track instead of letting the
 * wrapper break it, and a wide one still stops at the reference length rather
 * than stretching the composition out of proportion.
 * @param columns - usable terminal columns, or undefined when unmeasured.
 * @param reserved - cells the caller keeps for whatever it prints beside the bar.
 * @returns the track length in cells.
 */
export function contextBarCells(columns: number | undefined, reserved = 0): number {
  if (columns === undefined || !Number.isFinite(columns)) return BAR_CELLS
  const room = Math.floor(columns) - Math.max(0, Math.floor(reserved))
  return Math.max(BAR_MIN_CELLS, Math.min(BAR_CELLS, room))
}

/**
 * Format the session's decode throughput the way the Web stats pill does:
 * whole numbers from ten up, one decimal below.
 * @param tps - tokens per second.
 * @returns the number without its unit.
 */
export function formatTokensPerSecond(tps: number): string {
  const clamped = Math.max(0, tps)
  return clamped >= 10 ? String(Math.round(clamped)) : String(Math.round(clamped * 10) / 10)
}

/**
 * Render the whole metric row as one text line.
 *
 * The status row builds its fields from the typed reading instead, so it can
 * colour, abbreviate and drop each one on its own; this line is the plain
 * single-string form for callers that print the metrics verbatim.
 * @param metrics - folded session metrics.
 * @returns the usage fields and the context field joined by ` · `.
 */
export function formatSessionMetrics(metrics: SessionMetrics): string {
  return [
    String(metrics.turns) + ' turns',
    String(metrics.steps) + ' steps',
    metrics.tokensPerSecond === undefined ? '— tok/s' : formatTokensPerSecond(metrics.tokensPerSecond) + ' tok/s',
    formatTokenSplit(metrics) ?? '— tok',
    'cache ' + (metrics.cacheHit === undefined ? '—' : metrics.cacheHit + '%'),
    formatContext(metrics),
  ].join('  ·  ')
}

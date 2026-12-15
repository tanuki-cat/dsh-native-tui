/**
 * The header and the two-line status block the terminal repaints on every event.
 *
 * Extracted from `app.ts` so the paint logic is readable on its own and the
 * application file stays a wiring layer.
 *
 * @module dsh-native-tui/ui/status-line
 */

import type { Context } from '@deepseek-ai/cordis'
import { homedir } from 'node:os'
import type { AgentPresetService } from '../runtime/agent.js'
import type { CompactionReading, ContextMeterReading, SessionMetrics, SessionStats } from '../runtime/metrics.js'
import {
  collectSessionMetrics,
  formatContextSegment,
  formatTokenCount,
  formatTokensPerSecond,
} from '../runtime/metrics.js'
import type { Palette } from './theme.js'
import { sanitizeTerminalText } from '../runtime/terminal-text.js'
import { MODE_LABELS, type InteractionMode } from '../interaction-modes.js'
import type { StatusBarTarget, StatusSegment } from './status-bar.js'

/** The pi-tui text components the status rows write into. */
export interface StatusRows {
  readonly header: { setText(text: string): void }
  readonly status: StatusBarTarget
}

/** Live state one repaint reads. */
export interface StatusInput {
  readonly title: string
  readonly sessionId: string
  /** Accepted Session title from the `title` projection; absent before one exists. */
  readonly sessionTitle?: string
  readonly cwd: string
  /** Branch of the workspace's repository; absent when the directory is outside Git. */
  readonly gitBranch?: string
  readonly running: boolean
  readonly provider: string
  readonly model: string
  readonly reasoningEffort: string | undefined
  readonly interactionMode?: InteractionMode | 'custom'
  readonly permissionPreset?: string
  readonly preset: string | undefined
  readonly attachmentCount: number
  readonly contextWindow: number | undefined
  /**
   * Token meter reading when that service is mounted; absent in compositions
   * without it, where the durable log's last prompt stands in.
   */
  readonly contextMeter: ContextMeterReading | undefined
  readonly compaction?: CompactionReading
  readonly compactionBaselinePercent?: number
  readonly stats: SessionStats | undefined
  readonly events: readonly unknown[]
}

/** Split one context line into the colored head and its dim detail. */
/**
 * The glyph in front of one status field, so each category is recognizable
 * before its text is read.
 *
 * Every glyph is a single cell wide in a terminal — the emoji a screenshot may
 * suggest are two cells and shift the row by a column — and every one comes
 * from a block that plain terminal fonts already carry. The workspace, state
 * and context glyphs also give those fields a shape at widths where their
 * labels are the first thing to go.
 */
const FIELD_GLYPHS = {
  provider: '✦ ',
  workspace: '⌂ ',
  branch: '⎇ ',
  ready: '● ',
  working: '◐ ',
  context: '▤ ',
  prompt: '↑',
  output: '↓',
  cache: '◍ ',
  throughput: '⧗ ',
  preset: '◈ ',
} as const

/**
 * Which of the two status lines a field belongs to.
 *
 * The first line says where this session is and what it is doing — the facts an
 * operator checks before typing; the second says what the session has cost so
 * far. Splitting them keeps each line short enough to centre without wrapping,
 * and leaves the busier line free to shed fields when the terminal narrows.
 */
const IDENTITY_ROW = 0
const USAGE_ROW = 1

/** Fold the status-bar metrics from one repaint's inputs. */
export type MetricsFold = (
  events: readonly never[],
  stats: SessionStats | undefined,
  contextWindow: number | undefined,
  meter: ContextMeterReading | undefined,
  compaction?: CompactionReading,
) => SessionMetrics

/**
 * Repaint the header and the status block.
 *
 * The fold runs on every Session event, so callers that repaint often pass a
 * memoizing one; the plain fold is the default for one-shot renderers.
 * @param rows - the text components to update.
 * @param palette - colours.
 * @param input - the current session state.
 * @param fold - metric fold, normally a memo over the whole event log.
 */
export function renderStatusRows(
  rows: StatusRows,
  palette: Palette,
  input: StatusInput,
  fold?: MetricsFold,
): void {
  const label = (value: string): string => sanitizeTerminalText(value).replace(/[\n\t]/gu, ' ').trim()
  const product = palette.bold(label(input.title))
  const sessionTitle = input.sessionTitle === undefined ? '' : label(input.sessionTitle)
  rows.header.setText(
    (sessionTitle === '' ? product : product + palette.dim(' · ') + palette.bold(sessionTitle)) + '\n'
    + palette.dim(label(input.sessionId)),
  )
  const state = input.running
    ? palette.warning(FIELD_GLYPHS.working + 'Working')
    : palette.ready(FIELD_GLYPHS.ready + 'Ready')
  const thinking = input.reasoningEffort === undefined ? ''
    : ' ' + label(String(input.reasoningEffort))
  const metrics = fold === undefined
    ? collectSessionMetrics(input.events as never, input.stats, input.contextWindow, input.contextMeter, input.compaction)
    : fold(input.events as never, input.stats, input.contextWindow, input.contextMeter, input.compaction)
  const model = palette.bold(palette.model(label(input.model) + thinking))
  const cwd = workspacePath(label(input.cwd))
  const status: StatusSegment[] = [{
    text: palette.accent(FIELD_GLYPHS.provider) + palette.dim(label(input.provider))
    + palette.dim('/') + model,
    // The provider is the first thing a narrow row gives up: the model alone
    // still says which agent is answering.
    compact: model,
    row: IDENTITY_ROW,
  }, {
    text: palette.dim(FIELD_GLYPHS.workspace) + palette.workspace(cwd),
    compact: palette.dim(FIELD_GLYPHS.workspace)
    + palette.workspace(cwd.split(/[\\/]/u).filter(Boolean).at(-1) ?? cwd),
    priority: 2,
    row: IDENTITY_ROW,
  }]
  // The branch belongs to the workspace beside it, and a directory outside Git
  // has none, so the row then names the path alone.
  const branch = input.gitBranch === undefined ? '' : label(input.gitBranch)
  if (branch !== '') status.push({
    text: palette.dim(FIELD_GLYPHS.branch) + palette.accent(branch),
    compact: palette.accent(branch),
    priority: 2,
    row: IDENTITY_ROW,
  })
  status.push({ text: state, row: IDENTITY_ROW })
  const percent = metrics.contextPercent
  const usedShare = metrics.contextEstimateTokens !== undefined && metrics.compaction?.state === 'known'
    ? metrics.contextEstimateTokens / metrics.compaction.window * 100 : percent
  const context = percent !== undefined && metrics.compaction !== undefined && metrics.compaction.state !== 'known'
    ? palette.accent : palette.context(usedShare, metrics.contextCompactPercent)
  const contextLabel = formatContextSegment(metrics)
  status.push({
    text: context(contextLabel === undefined ? FIELD_GLYPHS.context + 'Context —' : FIELD_GLYPHS.context + contextLabel.text),
    compact: context(contextLabel === undefined ? FIELD_GLYPHS.context + '—' : FIELD_GLYPHS.context + contextLabel.compact),
    row: USAGE_ROW,
  })
  if (input.compactionBaselinePercent !== undefined) {
    const baseline = palette.accent(String(Math.round(input.compactionBaselinePercent * 100) / 100) + '%')
    status.push({ text: palette.dim('Compaction baseline ') + baseline, compact: palette.dim('base ') + baseline, row: USAGE_ROW })
  }
  if (input.attachmentCount > 0) status.push({ text: palette.accent('attached ' + String(input.attachmentCount)), row: IDENTITY_ROW })
  // The two halves stay apart because they are priced apart: what the session
  // sent and what it generated never share a rate.
  const promptTokens = metrics.promptTokens
  const outputTokens = metrics.outputTokens
  if (promptTokens > 0 || outputTokens > 0) {
    const halves = [
      ...(promptTokens > 0 ? [palette.success(FIELD_GLYPHS.prompt + formatTokenCount(promptTokens))] : []),
      ...(outputTokens > 0 ? [palette.model(FIELD_GLYPHS.output + formatTokenCount(outputTokens))] : []),
    ]
    status.push({ text: halves.join(' '), priority: 6, row: USAGE_ROW })
  }
  if (metrics.cacheHit !== undefined) {
    // The label stays with the figure: a bare percentage beside the context
    // share would read as a second occupancy.
    status.push({ text: palette.preset(FIELD_GLYPHS.cache + 'cache ' + metrics.cacheHit + '%'), priority: 5, row: USAGE_ROW })
  }
  if (metrics.tokensPerSecond !== undefined) {
    const rate = formatTokensPerSecond(metrics.tokensPerSecond)
    status.push({ text: palette.success(FIELD_GLYPHS.throughput + rate + ' tok/s'), priority: 4, row: USAGE_ROW })
  }
  // Turn and step counters close the row: they describe the session rather than
  // the next request, so they are the first fields a narrow terminal gives up.
  // They carry no abbreviation — `12s` would read as twelve seconds.
  if (metrics.turns > 0) status.push({ text: palette.accent(String(metrics.turns) + ' turns'), priority: 6, row: USAGE_ROW })
  if (metrics.steps > 0) status.push({ text: palette.accent(String(metrics.steps) + ' steps'), priority: 6, row: USAGE_ROW })
  if (input.preset !== undefined) {
    status.push({ text: palette.dim(FIELD_GLYPHS.preset) + palette.preset(label(input.preset)), compact: palette.preset(label(input.preset)), priority: 3, row: USAGE_ROW })
  }
  // Mode and the native permission close the usage line: they qualify how the
  // session runs, which belongs beside what it has spent rather than on a row of
  // its own. The shortcut hints that used to sit with them are gone — they only
  // repeat the keymap /help documents.
  const mode = input.interactionMode
  if (mode !== undefined) {
    const text = mode === 'custom'
      ? palette.warning('custom mode')
      : (mode === 'off' ? palette.dim : mode === 'accept-edits' ? palette.success : palette.warning)(MODE_LABELS[mode] + (mode === 'auto' ? ' · EXP' : ''))
    status.push({ text, priority: 1, row: USAGE_ROW })
  }
  if ((mode === 'off' || mode === undefined) && input.permissionPreset !== undefined) {
    const permission = (input.permissionPreset === 'danger-full-access' ? palette.warning : palette.accent)(label(input.permissionPreset))
    status.push({ text: palette.dim('permission ') + permission, compact: permission, priority: 1, row: USAGE_ROW })
  }
  rows.status.setSegments(status)
}

/** Replace the home directory only at a path boundary. */
export function workspacePath(cwd: string, home = homedir()): string {
  if (cwd === home) return '~'
  if (!cwd.startsWith(home)) return cwd
  const boundary = cwd[home.length]
  return boundary === '/' || boundary === '\\' ? '~' + cwd.slice(home.length) : cwd
}

/** Longest workspace label woven into the terminal window title. */
const WINDOW_TITLE_WORKSPACE_CHARS = 48
/** Longest Session title woven into the terminal window title. */
const WINDOW_TITLE_SESSION_CHARS = 48

/** Bound one window-title segment without splitting a surrogate pair. */
function clipWindowTitle(value: string, max: number): string {
  if (value.length <= max) return value
  const end = max - 1
  const last = value.charCodeAt(end - 1)
  return value.slice(0, last >= 0xd800 && last <= 0xdbff ? end - 1 : end) + '…'
}

/**
 * Terminal window title naming the workspace this session edits.
 *
 * A terminal tab otherwise shows only the launcher name, so several sessions
 * opened from different checkouts are indistinguishable in the tab strip. The
 * label pairs the product with the working directory's last segment, mirroring
 * how pi titles its tabs (`π − <workspace>`).
 * @param title - configured product title.
 * @param cwd - workspace directory the session runs in.
 * @param sessionTitle - accepted Session title, when one exists.
 * @returns one single-line title, safe for an OSC 0 sequence.
 */
export function terminalWindowTitle(title: string, cwd: string, sessionTitle?: string): string {
  // OSC 0 is terminated by BEL, so control characters would truncate the title
  // or inject a second sequence; the label is flattened to visible text.
  const clean = (text: string): string => text.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').trim()
  const product = clean(title)
  const workspace = clean(cwd).replace(/[\\/]+$/u, '').split(/[\\/]/u).at(-1) ?? ''
  const parts: string[] = []
  if (product !== '') parts.push(product)
  const session = sessionTitle === undefined ? '' : clean(sessionTitle)
  if (session !== '') parts.push(clipWindowTitle(session, WINDOW_TITLE_SESSION_CHARS))
  const label = clipWindowTitle(workspace, WINDOW_TITLE_WORKSPACE_CHARS)
  if (label !== '') parts.push(label)
  return parts.join(' · ')
}

/** Read the session's preset through the host registry. */
export function currentPreset(presets: AgentPresetService | undefined, ctx: Context): string | undefined {
  return presets?.composedPreset(ctx)
}

/**
 * `/context`: what the next request costs and what that context is made of.
 *
 * The status row shows only the occupancy percentage. This command prints the
 * reference panel's layout: a title, the window as a dot matrix with the legend
 * beside it, the compaction trigger with the command that overrides it, and the
 * composition closed by the window's free space.
 *
 * The two halves are measured differently, and the report says so rather than
 * inviting an addition: occupancy is anchored to the provider's own prompt
 * count, while the composition is the token meter's fixed-estimator view of the
 * same surface. Measured on a real session that estimator prices the surface
 * about 1.4x higher, because it charges every tool result and every CJK
 * character at a flat rate where the provider's tokenizer does not. Printing the
 * estimator's total as a second "context size" made the two figures read as a
 * counting bug, so the legend states shares of the window, and the estimator's
 * own total appears only in the note that explains the gap.
 *
 * @module dsh-native-tui/ui/commands/context-stats
 */

import { visibleWidth } from '@earendil-works/pi-tui'
import {
  CONTEXT_FILL_GLYPH,
  CONTEXT_FREE_GLYPH,
  contextBarCells,
  contextComposition,
  contextCompositionGrid,
  formatSharePercent,
  formatTokenCount,
  type ContextBreakdown,
  type SessionMetrics,
} from '../../runtime/metrics.js'
import { sanitizeTerminalText } from '../../runtime/terminal-text.js'
import type { Palette } from '../theme.js'
import type { CommandContext } from './context.js'
import { NL, terminalColumns } from './shared.js'

/** Glyph opening the free-space row, which no composition bucket owns. */
const FREE_GLYPH = '○'

/**
 * Cells the report keeps clear of the panel.
 *
 * The notice surface prefixes the first line with `i ` and indents every
 * continuation line by two, so a panel sized to the full width would wrap and
 * lose its shape on exactly the terminals that need it most.
 */
const RESERVED_COLUMNS = 4

/** Blank cells between the matrix and the legend beside it. */
const COLUMN_GAP = 2

/** Narrowest matrix worth drawing beside a legend; below this the panel stacks. */
const MIN_MATRIX_COLUMNS = 16

/** Rows the matrix uses when it sits above the legend instead of beside it. */
const MATRIX_ROWS = 8

/** Panel title, worded as the reference panel words it. */
const TITLE = 'Context Usage'

/** Legend heading above the per-bucket rows. */
const LEGEND_HEADING = 'Token usage by category'

/** Extra figures the handler knows that the folded metrics do not carry. */
export interface ContextReportOptions {
  /** Routed model, as `provider/model`, named in the headline like the reference panel names its model. */
  readonly route?: string
  /** Terminal columns, so the panel sizes itself instead of wrapping. */
  readonly columns?: number
}

/** Pad a line to a column width; ANSI bytes would otherwise count as cells. */
function pad(text: string, width: number): string {
  return text + ' '.repeat(Math.max(0, width - visibleWidth(text)))
}

/**
 * Build the `/context` notice body.
 *
 * Kept apart from the handler so the wording is testable without a Host: every
 * branch is a different silence (no sample yet, no meter, empty surface), and
 * each one says which it is instead of printing zeros.
 * @param metrics - the same folded metrics the status row renders.
 * @param breakdown - token meter composition, or undefined when unmounted.
 * @param palette - colours; the composition rows use the Web meter's per-bucket hues.
 * @param options - routed model label and terminal width.
 * @returns the notice body.
 */
export function contextReport(
  metrics: SessionMetrics,
  breakdown: ContextBreakdown | undefined,
  palette?: Palette,
  options: ContextReportOptions = {},
): string {
  const percent = metrics.contextPercent
  const estimate = metrics.contextEstimateTokens
  const window = metrics.contextWindowTokens
  // A palette-free caller still gets the panel, just without colour; a report
  // must never leak escape sequences into a plain notice surface.
  const paint = (role: 'dim' | 'bold', text: string): string => {
    const style = palette?.[role]
    return typeof style === 'function' ? style(text) : text
  }
  const dim = (text: string): string => paint('dim', text)
  const bold = (text: string): string => paint('bold', text)
  const tint = (bucket: 'system' | 'tools' | 'messages'): ((text: string) => string) =>
    typeof palette?.contextBucket === 'function' ? palette.contextBucket(bucket) : (text: string) => text
  // One decimal, as the reference panel prints its shares: enough to keep a
  // 0.06% bucket distinct from an empty one, and short enough to stay a column.
  const share = (value: number): string => String(Math.round(Math.max(0, value) * 10) / 10) + '%'
  // The trigger keeps two decimals, because a configured threshold such as
  // 50.848 must not read as the 50.85 the compactor rounds to.
  const precise = (value: number): string => String(Math.round(Math.max(0, value) * 100) / 100) + '%'

  const lines: string[] = [bold(TITLE)]
  const cells = contextBarCells(options.columns, RESERVED_COLUMNS)
  const composition = breakdown === undefined ? undefined : contextComposition(breakdown, percent ?? 0, tint, cells)

  // The legend column: everything the reference panel puts beside the matrix, in
  // the same order — the model and its figures, the compaction trigger and the
  // setting that moves it, then the composition and the space left in the window.
  const beside: string[] = []
  const route = options.route === undefined ? '' : sanitizeTerminalText(options.route)
  const prefix = route === '' ? '' : dim(route) + dim(' · ')
  if (percent === undefined) {
    beside.push(prefix + '—')
    beside.push(dim('Waiting for the first provider usage sample.'))
  } else {
    const figures = estimate === undefined || window === undefined
      ? ''
      : formatTokenCount(estimate) + '/' + formatTokenCount(window) + ' tokens '
    beside.push(prefix + figures + '(' + String(percent) + '%)')
  }
  const compaction = metrics.compaction
  let trigger = false
  if (compaction?.state === 'known') {
    trigger = true
    const configuredPercent = compaction.configuredPercent
    const configured = configuredPercent !== undefined && Math.abs(configuredPercent - compaction.percent) >= 0.01
      ? ' · configured ' + precise(configuredPercent) : ''
    beside.push('Auto-compact at ' + precise(compaction.percent) + ' of the window ('
      + compaction.tokens.toLocaleString('en-US') + ' tokens)' + configured + ' · ' + sanitizeTerminalText(compaction.route))
  } else if (compaction !== undefined) {
    trigger = true
    beside.push('Auto-compact: ' + compaction.state + (compaction.route === undefined ? '' : ' · ' + sanitizeTerminalText(compaction.route)))
  } else if (metrics.contextCompactPercent !== undefined) {
    trigger = true
    beside.push('Auto-compact at ' + precise(metrics.contextCompactPercent) + ' of the window')
  }
  // The reference panel names the setting that moves this threshold; the same
  // gesture here is the command that edits it, so the report stays actionable.
  if (trigger) beside.push(dim('To override, run /context threshold <percent>'))

  if (composition === undefined) {
    beside.push('', dim('Composition: unknown (the token meter is not mounted).'))
    lines.push('', ...beside)
    return lines.join(NL)
  }
  if (composition.rows.length === 0) {
    beside.push('', dim('Composition: the surface is still empty.'))
    lines.push('', ...beside)
    return lines.join(NL)
  }

  beside.push('', bold(LEGEND_HEADING))
  // Shares are of the WINDOW, not of the composition, so the used rows add up to
  // the headline percentage and the free-space row closes the window to 100%.
  // Without a measured window the composition's own share is the only honest
  // denominator left, and the rows then read as parts of the used surface.
  const windowShare = (tokens: number): number | undefined =>
    window === undefined || window <= 0 ? undefined : tokens / window * 100
  // One label column and one figure column, so the shares line up under each
  // other and a reader can compare them by position instead of by re-reading.
  const entries: Array<{ glyph: string; label: string; tokens: number; value: string }> = []
  for (const row of composition.rows) {
    const measured = windowShare(row.tokens)
    entries.push({
      glyph: tint(row.bucket)(CONTEXT_FILL_GLYPH),
      label: row.label,
      tokens: row.tokens,
      value: measured === undefined ? formatSharePercent(row.tenths) : share(measured),
    })
  }
  const free = estimate === undefined || window === undefined ? undefined : window - estimate
  if (free !== undefined && free > 0) {
    entries.push({
      glyph: dim(FREE_GLYPH),
      label: 'Free space',
      tokens: free,
      value: share(100 - (percent ?? 0)),
    })
  }
  const labelWidth = entries.reduce((widest, entry) => Math.max(widest, entry.label.length), 0)
  const amountWidth = entries.reduce((widest, entry) => Math.max(widest, formatTokenCount(entry.tokens).length), 0)
  // The colon stays against its label and the padding goes after it, so a short
  // label does not read as if its colon had drifted away from it.
  for (const entry of entries) {
    beside.push(entry.glyph + ' ' + (entry.label + ':').padEnd(labelWidth + 1)
      + formatTokenCount(entry.tokens).padStart(amountWidth) + ' tokens (' + entry.value + ')')
  }

  const legendWidth = beside.reduce((widest, line) => Math.max(widest, visibleWidth(line)), 0)
  const room = (options.columns === undefined ? undefined : Math.floor(options.columns) - RESERVED_COLUMNS)
  const matrixWidth = room === undefined ? undefined : Math.min(cells, room - legendWidth - COLUMN_GAP)
  if (room !== undefined && matrixWidth !== undefined && matrixWidth >= MIN_MATRIX_COLUMNS) {
    // The matrix is as tall as the legend beside it, so the panel reads as two
    // columns of one block rather than a bar with stray text under it.
    const grid = contextCompositionGrid(
      composition.shares, percent ?? 0, tint, matrixWidth, beside.length,
    )
    lines.push('')
    for (const [index, line] of beside.entries()) {
      lines.push(pad(grid[index] ?? '', matrixWidth) + ' '.repeat(COLUMN_GAP) + line)
    }
  } else {
    // Too narrow to sit beside the legend: the matrix goes above it at full
    // width instead of squeezing both into unreadable columns.
    const grid = contextCompositionGrid(
      composition.shares, percent ?? 0, tint, cells, MATRIX_ROWS,
    )
    lines.push('', ...grid, '', ...beside)
  }

  if (breakdown?.rebuilt === 'out-of-scale') {
    // The buckets were rescaled onto the occupancy, so they add up to it; say so,
    // because the meter's raw figures would not have.
    lines.push('', dim('Shares are measured against the same window, so they add up to the '
      + String(percent) + '% above (~' + formatTokenCount(composition.totalTokens)
      + ' tokens). Reasoning the request does not replay is left out and the split is scaled to the '
      + 'provider\'s own count, so this reads as one context instead of two competing totals.'))
  }
  return lines.join(NL)
}

/** The `/context` command. */
export function contextCommand(ctx: CommandContext): void {
  const { metrics, breakdown } = ctx.readContext()
  const report = { metrics: { ...metrics }, breakdown: breakdown === undefined ? undefined : { ...breakdown } }
  const route = ctx.modelSelection.current
  const label = route === undefined ? undefined : route.provider + '/' + route.model
  const options: ContextReportOptions = {
    ...(label === undefined ? {} : { route: label }),
    columns: terminalColumns(ctx),
  }
  ctx.notice('info', contextReport(report.metrics, report.breakdown, undefined, options), {
    ...report,
    ...(label === undefined ? {} : { route: label }),
  })
}

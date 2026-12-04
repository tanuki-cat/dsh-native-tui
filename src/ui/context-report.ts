import { Text, type Component } from '@earendil-works/pi-tui'
import type { ContextBreakdown, SessionMetrics } from '../runtime/metrics.js'
import { contextReport } from './commands/context-stats.js'
import type { Palette } from './theme.js'

/** Command-time figures, kept separate from the plain notice fallback. */
export interface ContextReportData {
  readonly metrics: SessionMetrics
  readonly breakdown: ContextBreakdown | undefined
  /** Routed model, so the headline names what the occupancy was measured against. */
  readonly route?: string
}

/**
 * Generate only UI-owned styling from the report's structured figures.
 *
 * The renderer passes its own width down rather than letting the bar assume a
 * reference length: a bar wider than the notice surface wraps into a second row
 * and the panel loses its shape, which is the one thing this layout is for.
 */
export class ContextReportMessage implements Component {
  constructor(private readonly report: ContextReportData, private readonly palette: Palette) {}

  render(width: number): string[] {
    const options = {
      ...(this.report.route === undefined ? {} : { route: this.report.route }),
      columns: width,
    }
    const text = contextReport(this.report.metrics, this.report.breakdown, this.palette, options)
      .replaceAll('\n', '\n  ')
    return new Text(this.palette.dim('i ') + text, 0, 0).render(width)
  }

  invalidate(): void {}
}

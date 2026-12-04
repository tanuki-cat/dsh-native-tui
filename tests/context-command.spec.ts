import { describe, expect, it } from 'vitest'
import { contextReport } from '../src/ui/commands/context-stats.js'
import type { ContextBreakdown, SessionMetrics } from '../src/runtime/metrics.js'
import { createPalette } from '../src/ui/theme.js'

/** Occupancy as the status row folds it for a session that has reported usage. */
function metricsOf(overrides: Partial<SessionMetrics> = {}): SessionMetrics {
  return {
    turns: 3,
    steps: 5,
    totalTokens: 71_000,
    promptTokens: 70_000,
    outputTokens: 1_000,
    contextPercent: 25,
    contextEstimateTokens: 261_613,
    contextWindowTokens: 1_000_000,
    contextCompactPercent: 80,
    ...overrides,
  }
}

/** A composition already rebased onto the occupancy, as the reader now returns it. */
const breakdown: ContextBreakdown = {
  systemTokens: 50_331,
  toolsTokens: 628,
  messageTokens: 210_654,
  rebuilt: 'out-of-scale',
}

/** The meter's raw, un-rebased figures, which can exceed the occupancy. */
const rawBreakdown: ContextBreakdown = { systemTokens: 50_331, toolsTokens: 628, messageTokens: 373_473 }

/** Wide enough for the matrix and the legend to sit side by side. */
const WIDE = 120

describe('context report', () => {
  it('opens with the panel title and the window matrix above the legend', () => {
    const lines = contextReport(metricsOf(), breakdown, undefined, { columns: WIDE }).split('\n')
    expect(lines[0]).toBe('Context Usage')
    expect(lines[1]).toBe('')
    // The matrix and the legend share rows: the first cell block and the model
    // headline sit on the same line, exactly as the reference panel lays it out.
    expect(lines[2]).toMatch(/^[●░]+  /u)
    expect(lines[2]).toContain('262K/1M tokens (25%)')
  })

  it('states the occupancy over the window the reference panel states it over', () => {
    const text = contextReport(metricsOf(), breakdown, undefined, { columns: WIDE, route: 'mock/context-model' })
    expect(text).toContain('mock/context-model · 262K/1M tokens (25%)')
  })

  it('fills only the occupied share of the matrix, never the whole block', () => {
    // The defect this pins: a fully filled matrix beside "25%" reads as 100%
    // occupancy, and that is what the panel shipped with.
    const text = contextReport(metricsOf({ contextPercent: 25 }), breakdown, undefined, { columns: WIDE })
    const cells = [...text].filter(char => char === '●').length
    const free = [...text].filter(char => char === '░').length
    expect(cells).toBeGreaterThan(0)
    // Roughly a quarter of the drawn cells are filled; the exact count depends on
    // the matrix height, which follows the legend length.
    expect(cells / (cells + free)).toBeGreaterThan(0.2)
    expect(cells / (cells + free)).toBeLessThan(0.3)
  })

  it('keeps every bucket inside the occupancy it belongs to', () => {
    // The defect this pins: on a real session one bucket (messages) read larger
    // than the whole context, because the meter prices reasoning the request
    // never replays. Rebasing makes the parts sum to the whole.
    const text = contextReport(metricsOf(), breakdown, undefined, { columns: WIDE })
    expect(text).not.toContain('~373K')
    expect(text).not.toContain('~305K')
    expect(text).toContain('262K tokens')
  })

  it('says the split was rescaled rather than claiming two totals', () => {
    const text = contextReport(metricsOf(), breakdown, undefined, { columns: WIDE })
    expect(text).toContain('Reasoning the request does not replay is left out')
    expect(text).toContain('scaled to the provider')
  })

  it('leaves a raw composition unexplained rather than inventing a caveat', () => {
    // Without the rebuild marker the figures are the meter's own; the report
    // must not claim a rescale that did not happen.
    const text = contextReport(metricsOf(), rawBreakdown, undefined, { columns: WIDE })
    expect(text).not.toContain('Reasoning the request does not replay')
  })

  it('states shares of the window so a sub-1% bucket does not read as zero', () => {
    const text = contextReport(metricsOf(), breakdown, undefined, { columns: WIDE })
    expect(text).toContain('(0.1%)')
    expect(text).not.toContain(' 0%')
  })

  it('closes the window with the free space left in it', () => {
    const text = contextReport(metricsOf(), breakdown, undefined, { columns: WIDE })
    expect(text).toContain('Free space:       738K tokens (75%)')
  })

  it('aligns the legend so the rows read as one table', () => {
    const text = contextReport(metricsOf(), breakdown, undefined, { columns: WIDE })
    const labels = ['system prompt', 'tool definitions', 'messages', 'Free space']
    const legend = text.split('\n').filter(line => labels.some(label => line.includes(label)))
    expect(legend).toHaveLength(labels.length)
    // Every legend row starts its label at the same offset, so the colours line up.
    const offsets = new Set(legend.map(line => line.indexOf(' ') - line.search(/[●○]/u)))
    expect(offsets.size).toBe(1)
  })

  it('reports an occupancy without a composition as unknown, not zero', () => {
    const text = contextReport(metricsOf(), undefined, undefined, { columns: WIDE })
    expect(text).toContain('262K/1M tokens (25%)')
    expect(text).toContain('Composition: unknown (the token meter is not mounted).')
    expect(text).not.toContain('system prompt')
    expect(text).not.toContain('tool definitions')
  })

  it('distinguishes an empty surface from an unmounted meter', () => {
    const text = contextReport(metricsOf(), { systemTokens: 0, toolsTokens: 0, messageTokens: 0 }, undefined, { columns: WIDE })
    expect(text).toContain('Composition: the surface is still empty.')
    expect(text).not.toContain('unknown')
  })

  it('waits for a sample before pricing anything', () => {
    // A session that has not settled a response yet has no percentage; printing
    // 0% would claim the context is empty.
    const text = contextReport(metricsOf({
      contextPercent: undefined,
      contextEstimateTokens: undefined,
      contextWindowTokens: undefined,
      contextCompactPercent: undefined,
    }), breakdown, undefined, { columns: WIDE })
    expect(text).toContain('Waiting for the first provider usage sample')
    expect(text).not.toContain('(0%)')
    // The composition is still knowable, so it is still printed, on an empty matrix.
    expect(text).toContain('system prompt')
    expect(text).toContain('░')
  })

  it('rounds a fractional fallback threshold to two decimal places', () => {
    const text = contextReport(metricsOf({ contextCompactPercent: 50.848123 }), breakdown, undefined, { columns: WIDE })
    expect(text).toContain('Auto-compact at 50.85% of the window')
  })

  it('omits the trigger line when the compactor has no threshold', () => {
    const text = contextReport(metricsOf({ contextCompactPercent: undefined }), undefined, undefined, { columns: WIDE })
    expect(text).not.toContain('Auto-compact')
    expect(text).not.toContain('To override')
  })

  it('names the command that moves the trigger it reports', () => {
    const text = contextReport(metricsOf(), breakdown, undefined, { columns: WIDE })
    expect(text).toContain('To override, run /context threshold <percent>')
  })

  it('drops the figures when the window is unknown', () => {
    // A window the meter never recorded still yields an occupancy percentage
    // from the catalog value, but there is no denominator to show beside it.
    const text = contextReport(metricsOf({ contextWindowTokens: undefined, contextEstimateTokens: undefined }), breakdown, undefined, { columns: WIDE })
    expect(text).toContain('(25%)')
    expect(text).not.toContain('/1M tokens')
  })

  it('stacks the matrix above the legend when the panel is too narrow', () => {
    // Squeezing both into unreadable columns is worse than stacking them: the
    // matrix keeps its width and the legend keeps its lines.
    const text = contextReport(metricsOf(), breakdown, undefined, { columns: 50 })
    const rows = text.split('\n')
    const lastMatrixRow = rows.findLastIndex(line => /^[●░]+$/u.test(line))
    const firstLegendRow = rows.findIndex(line => line.includes('Token usage by category'))
    expect(lastMatrixRow).toBeGreaterThan(-1)
    expect(firstLegendRow).toBeGreaterThan(lastMatrixRow)
  })

  it('colors each bucket row and its matrix cells the same way', () => {
    const palette = createPalette('dark')
    const text = contextReport(metricsOf(), breakdown, palette, { columns: WIDE })
    // Read the palette's own hues rather than parsing escape sequences back out
    // of the report: a row must carry the colour its bucket owns.
    const labels = ['system prompt', 'tool definitions', 'messages']
    const rows = text.split('\n').filter(line => labels.some(label => line.includes(label)))
    expect(rows).toHaveLength(3)
    // The label column is padded, so every bucket's colon sits at one offset.
    expect(rows[0]).toContain(palette.contextBucket('system')('●'))
    expect(rows[1]).toContain(palette.contextBucket('tools')('●'))
    expect(rows[2]).toContain(palette.contextBucket('messages')('●'))
    // The matrix repeats the hue of every bucket in the legend, including the
    // 0.1% tool schema: it keeps a minimum cell so no row points at a missing colour.
    // A bucket owns a run of cells and is painted as one span, so the run is
    // matched by the bucket's own colour rather than by a single glyph.
    const matrix = text.split('\n').slice(0, 5).join('\n')
    for (const bucket of ['system', 'tools', 'messages'] as const) {
      const open = palette.contextBucket(bucket)('●')
      expect(matrix).toContain(open.slice(0, open.indexOf('●')))
    }
  })

  it('stays plain when no palette is supplied', () => {
    // The notice surface is plain text by default, so the report must not leak
    // escape sequences when a caller omits colours.
    expect(contextReport(metricsOf(), breakdown)).not.toContain('\u001B')
  })

  it('keeps every line free of tabs so the notice renders intact', () => {
    expect(contextReport(metricsOf(), breakdown)).not.toContain('\t')
  })
})

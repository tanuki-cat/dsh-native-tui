import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { describe, expect, it } from 'vitest'
import { contextCommand, contextReport } from '../src/ui/commands/context-stats.js'
import type { CommandContext } from '../src/ui/commands/context.js'
import type { ContextReportData } from '../src/ui/context-report.js'
import { TranscriptRenderer } from '../src/ui/transcript-renderer.js'
import { createPalette, markdownTheme } from '../src/ui/theme.js'
import type { TranscriptBlock } from '../src/ui/transcript.js'
import type { ContextBreakdown, SessionMetrics } from '../src/runtime/metrics.js'

const metrics = (): SessionMetrics => ({ turns: 3, steps: 5, totalTokens: 71000,
  promptTokens: 70_000, outputTokens: 1_000,
  contextPercent: 25, contextEstimateTokens: 261613, contextWindowTokens: 1000000, contextCompactPercent: 80 })
const breakdown = (): ContextBreakdown => ({ systemTokens: 50331, toolsTokens: 628, messageTokens: 210654, rebuilt: 'out-of-scale' })

/** Every legend row, in the order the panel prints them. */
const LEGEND_LABELS = ['system prompt', 'tool definitions', 'messages', 'Free space']

function harness(theme: 'dark' | 'light' | 'plain' = 'dark', figures = { metrics: metrics(), breakdown: breakdown() as ContextBreakdown | undefined }) {
  const palette = createPalette(theme)
  const notices: TranscriptBlock[] = []
  const ctx = { palette, readContext: () => figures, modelSelection: { current: { provider: 'mock', model: 'context-model' } },
    tui: { terminal: { columns: 100 } },
    notice: (tone: 'info', text: string, contextReport?: ContextReportData) => {
      notices.push({ kind: 'notice', tone, text, seq: 1, ...(contextReport === undefined ? {} : { contextReport }) })
    },
  } as unknown as CommandContext
  const renderer = new TranscriptRenderer({ palette, markdown: markdownTheme(palette), showReasoning: true, maxEntries: 100 })
  const render = (width = 100): string[] => { renderer.set([], notices); return renderer.container.render(width) }
  contextCommand(ctx)
  return { palette, notices, renderer, render, figures }
}

describe('context command final rendering', () => {
  it.each(['dark', 'light', 'plain'] as const)('retains bucket colors and occupancy through the %s notice pipeline', theme => {
    const h = harness(theme), rows = h.render()
    // The matrix is the block of cell rows above the legend; its runs repeat the
    // hue every legend row claims, so colour pairs each bucket with its cells.
    const matrix = rows.filter(row => /[●░]{8,}/u.test(stripTerminalSequences(row)) && !LEGEND_LABELS.some(label => row.includes(label)))
    expect(matrix.length).toBeGreaterThan(0)
    // A bucket owns a run of cells and is painted as one span, so the run is
    // matched by the bucket's own colour rather than by a single glyph.
    for (const bucket of ['system', 'tools', 'messages'] as const) {
      const open = h.palette.contextBucket(bucket)('●')
      expect(matrix.join('')).toContain(open.slice(0, open.indexOf('●')))
    }
    for (const [bucket, label] of [['system', 'system prompt'], ['tools', 'tool definitions'], ['messages', 'messages']] as const) {
      const row = rows.find(candidate => candidate.includes(label))!
      expect(row).toContain(h.palette.contextBucket(bucket)('●'))
    }
    const plain = rows.map(stripTerminalSequences).join('\n')
    expect(plain).toContain('262K/1M tokens (25%)')
    expect(plain).toContain('50.3K tokens (5%)')
    expect(plain).toContain('628 tokens (0.1%)')
    expect(plain).toContain('211K tokens (21.1%)')
    expect(plain).toContain('Free space:       738K tokens (75%)')
    expect(rows.every(row => visibleWidth(row) <= 100)).toBe(true)
    expect(h.notices[0]?.kind === 'notice' ? h.notices[0].text : '').not.toContain('\x1b')
    if (theme === 'plain') expect(rows.join('\n')).not.toContain('\x1b')
  })

  it.each([1, 12, 40, 50, 80])('keeps all themed rows within %i columns', width => {
    for (const theme of ['dark', 'light', 'plain'] as const) expect(harness(theme).render(width).every(row => visibleWidth(row) <= width)).toBe(true)
  })

  it('strips terminal controls from the compaction route', () => {
    const h = harness('dark', {
      metrics: {
        ...metrics(),
        compaction: {
          state: 'known',
          route: 'local/model\x1b]52;c;CLIPBOARD\x07\x1b[31m',
          tokens: 800_000,
          window: 1_000_000,
          percent: 80,
        },
      },
      breakdown: breakdown(),
    })
    const rendered = h.render().join('\n')
    expect(rendered).not.toContain('\x1b]52;')
    expect(rendered).not.toContain('CLIPBOARD')
    expect(stripTerminalSequences(rendered)).toContain('Auto-compact at 80% of the window (800,000 tokens) · local/model')
    expect(rendered).toContain(h.palette.contextBucket('system')('●'))
  })

  it('keeps the command-time metrics and composition when their source objects change', () => {
    const h = harness()
    Object.assign(h.figures.metrics, { contextPercent: 99, contextEstimateTokens: 990000 })
    Object.assign(h.figures.breakdown!, { systemTokens: 0, toolsTokens: 0, messageTokens: 990000 })
    const rendered = h.render().map(stripTerminalSequences).join('\n')
    expect(rendered).toContain('(25%)')
    expect(rendered).toContain('50.3K tokens (5%)')
    expect(rendered).not.toContain('99%')
  })

  it('recolors the retained report on a palette refresh', () => {
    const h = harness()
    expect(h.render().join('\n')).toContain('\x1b[38;5;141m●')
    Object.assign(h.palette, createPalette('light'))
    h.renderer.refreshPalette()
    const changed = h.render().join('\n')
    expect(changed).toContain('\x1b[38;5;98m●')
    expect(changed).not.toContain('\x1b[38;5;141m')
  })

  it('does not treat ordinary report-looking text as trusted styling', () => {
    const h = harness()
    h.notices.splice(0, 1, { kind: 'notice', tone: 'info', text: '\x1b]52;c;CLIPBOARD\x07' + contextReport(metrics(), breakdown(), h.palette) + '\x9b31m\x1b[2J' })
    const rendered = h.render().join('\n')
    for (const code of ['\x1b]52;', '\x1b[2J', '\x9b', '\x1b[38;5;141m', '\x1b[38;5;39m']) expect(rendered).not.toContain(code)
    expect(stripTerminalSequences(rendered)).toContain('(25%)')
  })

  it('builds rich report styling from data rather than the notice text', () => {
    const h = harness(), block = h.notices[0]!
    h.notices[0] = { ...block, text: '\x1b]52;c;CLIPBOARD\x07FORGED_REPORT' } as TranscriptBlock
    const rendered = h.render().join('\n')
    expect(rendered).toContain(h.palette.contextBucket('tools')('●'))
    expect(rendered).not.toContain('FORGED_REPORT')
    expect(rendered).not.toContain('\x1b]52;')
  })

  it.each(['unmounted', 'empty', 'waiting'] as const)('preserves the %s report state', state => {
    const value = metrics()
    if (state === 'waiting') Object.assign(value, { contextPercent: undefined, contextEstimateTokens: undefined, contextWindowTokens: undefined })
    const composition = state === 'unmounted' ? undefined : state === 'empty' ? { systemTokens: 0, toolsTokens: 0, messageTokens: 0 } : breakdown()
    const h = harness('dark', { metrics: value, breakdown: composition })
    const rendered = h.render().map(stripTerminalSequences).join('\n')
    expect(rendered).toContain(state === 'unmounted' ? 'Composition: unknown' : state === 'empty' ? 'surface is still empty' : 'Waiting for the first provider usage sample')
    if (state === 'waiting') expect(rendered).not.toContain('(0%)')
  })
})

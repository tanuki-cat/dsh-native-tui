import { describe, expect, it } from 'vitest'
import { visibleWidth } from '@earendil-works/pi-tui'
import { stripVTControlCharacters } from 'node:util'
import { createSessionMetricsMemo } from '../src/runtime/metrics.js'
import { createPalette } from '../src/ui/theme.js'
import { StatusBar } from '../src/ui/status-bar.js'
import { renderStatusRows, terminalWindowTitle, workspacePath, type StatusInput } from '../src/ui/status-line.js'

const palette = createPalette('plain')

function rows() {
  const state = { header: '' }
  // Two lines and centred, matching how the application mounts the block.
  const status = new StatusBar(' · ', { lines: 2, align: 'center' })
  return {
    state, status,
    rows: {
      header: { setText: (text: string) => { state.header = text } },
      status,
    },
  }
}

function inputOf(overrides: Partial<StatusInput> = {}): StatusInput {
  return {
    title: 'Test TUI', sessionId: 'session-1', cwd: '/tmp/work', running: false,
    provider: 'provider', model: 'model', reasoningEffort: 'max', preset: 'ptc', attachmentCount: 0,
    contextWindow: 1_000_000, contextMeter: { tokens: 400_000 },
    stats: { turns: 2, steps: 3, decodeMs: 2000, decodeTokens: 100 }, events: [], ...overrides,
  }
}

function painted(overrides: Partial<StatusInput> = {}, theme: 'plain' | 'dark' | 'light' = 'plain') {
  const result = rows()
  renderStatusRows(result.rows, createPalette(theme), inputOf(overrides))
  return result
}

/** Both status lines joined by a newline, so an assertion sees the whole block. */
const full = (bar: StatusBar): string => bar.render(1000).join('\n')

/**
 * One rendered line without its centring padding, which is layout, not content.
 *
 * Centring only pads the left side, and that padding precedes the first escape
 * sequence, so stripping it works for styled and plain lines alike.
 */
const content = (bar: StatusBar, width = 1000, index = 0): string => bar.render(width)[index]!.replace(/^ +/u, '')

describe('renderStatusRows', () => {
  it('keeps the title and session in the header and moves cwd to the status bar', () => {
    const { state, status } = painted()
    expect(state.header).toBe('Test TUI\nsession-1')
    expect(full(status)).toContain('/tmp/work')
  })

  it('shows the accepted session title in the header without dropping the session id', () => {
    const { state } = painted({ sessionTitle: 'Fix TUI login' })
    expect(state.header).toBe('Test TUI · Fix TUI login\nsession-1')
  })

  it('groups model and effort, workspace, state, context and metrics with dots', () => {
    const { status } = painted({ attachmentCount: 2 })
    // The first line says where the session is and what it is doing; the second
    // says what it has cost and how it runs. Each field is marked by its glyph.
    expect([content(status, 1000, 0), content(status, 1000, 1)]).toEqual([
      '✦ provider/model max · ⌂ /tmp/work · ● Ready · attached 2',
      '▤ Context 40% (400K/1M) · ⧗ 50 tok/s · 2 turns · 3 steps · ◈ ptc',
    ])
  })

  it.each([['manual', 'manual mode'], ['accept-edits', 'accept edits'], ['plan', 'plan mode'], ['auto', 'auto mode · EXP'], ['custom', 'custom mode'], ['off', 'off']] as const)('keeps %s visible beside the shortcuts', (interactionMode, label) => {
    // The mode closes the usage line, after the fields describing the session.
    const { status } = painted({ interactionMode })
    expect(content(status, 1000, 1).endsWith(' · ' + label)).toBe(true)
  })

  it.each(['read-only', 'workspace-write', 'danger-full-access', 'custom', 'profile-native'])('preserves native %s permission at normal and narrow widths', permissionPreset => {
    const { status } = painted({ interactionMode: 'off', permissionPreset })
    expect(full(status)).toContain('off · permission ' + permissionPreset)
    // Mode and permission carry the lowest drop priority: they are the last
    // fields a narrowing row gives up, after the counters and the cache share.
    expect(status.render(50)[1]).toContain(permissionPreset)
    expect(status.render(32)[1]).not.toContain('cache')
  })

  it('refreshes permissions without retaining the previous selection', () => {
    const result = painted({ interactionMode: 'off', permissionPreset: 'workspace-write' })
    renderStatusRows(result.rows, palette, inputOf({ interactionMode: 'off', permissionPreset: 'read-only' }))
    expect(full(result.status)).toContain('permission read-only')
    expect(full(result.status)).not.toContain('workspace-write')
  })

  it('shows native permissions when the mode service is absent and omits missing values', () => {
    expect(full(painted({ permissionPreset: 'workspace-write' }).status)).toContain('permission workspace-write')
    const line = full(painted({ interactionMode: 'off' }).status)
    expect(line).not.toContain('permission ')
    expect(line).not.toContain('undefined')
  })

  it('does not repeat a TUI mode as a native permission', () => {
    const { status } = painted({ interactionMode: 'manual', permissionPreset: 'manual' })
    expect(full(status)).toContain('manual mode')
    expect(full(status)).not.toContain('permission ')
  })

  it('names the workspace branch beside its directory and omits it outside Git', () => {
    const { status } = painted({ gitBranch: 'feat/status-line' })
    expect(full(status)).toContain('provider/model max · ⌂ /tmp/work · ⎇ feat/status-line · ● Ready')
    expect(full(painted().status)).not.toContain('⎇')
  })

  it('colors the branch label dim and the branch name with the accent', () => {
    const dark = createPalette('dark')
    const line = full(painted({ gitBranch: 'main' }, 'dark').status)
    expect(line).toContain(dark.dim('⎇ ') + dark.accent('main'))
  })

  it('drops the git label before the branch name in a narrow row', () => {
    // At this width the workspace has already fallen back to its directory name,
    // and the branch glyph is the next thing to go; the branch itself stays.
    const line = painted({ gitBranch: 'main' }).status.render(50)[0]!
    expect(line).toContain('main · ● Ready')
    expect(painted({ gitBranch: 'main' }).status.render(44)[0]).not.toContain('⎇ main')
  })

  it('shows Working and running shortcuts while omitting an unset reasoning level', () => {
    const { status } = painted({ running: true, reasoningEffort: undefined })
    expect(full(status)).toContain('provider/model · ⌂ /tmp/work · ◐ Working')
    expect(full(status)).not.toContain('default')
  })

  it('distinguishes the warm model, green workspace and violet idle state', () => {
    const { status } = painted({ attachmentCount: 2, contextMeter: { tokens: 700_000 } }, 'dark')
    const line = full(status)
    expect(line).toContain('\u001B[2mprovider')
    const palette = createPalette('dark')
    expect(line).toContain(palette.bold(palette.model('model max')))
    expect(line).toContain(palette.dim('⌂ ') + palette.workspace('/tmp/work'))
    expect(line).toContain(palette.ready('● Ready'))
    expect(line).not.toContain(palette.error('max'))
    expect(line).toContain('\u001B[38;5;141mptc')
    expect(line).toContain('\u001B[38;5;117mattached 2')
    expect(line).toContain(palette.warning('▤ Context 70% (700K/1M)'))
    expect(full(painted({ interactionMode: 'off', permissionPreset: 'danger-full-access' }, 'dark').status))
      .toContain('\u001B[33mdanger-full-access')
  })

  it.each(['dark', 'light'] as const)('gives each usage field its category accent in %s', theme => {
    const palette = createPalette(theme)
    const metrics = { turns: 4, steps: 51, tokensPerSecond: 136, totalTokens: 7_100_000,
      promptTokens: 7_000_000, outputTokens: 100_000,
      cacheHit: '95', contextPercent: 19, contextCompactPercent: 80 }
    const result = rows()
    renderStatusRows(result.rows, palette, inputOf(), () => metrics)
    const line = full(result.status)
    expect(line).toContain(palette.accent('▤ Context 19%'))
    expect(line).toContain(palette.accent('4 turns'))
    expect(line).toContain(palette.accent('51 steps'))
    expect(line).toContain(palette.success('⧗ 136 tok/s'))
    // The two halves are priced apart, so each keeps its own accent.
    expect(line).toContain(palette.success('↑7M') + ' ' + palette.model('↓100K'))
    expect(line).toContain(palette.preset('◍ cache 95%'))
  })

  it('omits empty usage statistics before a model has run without inventing context', () => {
    const { status } = painted({ stats: undefined, events: [], contextMeter: {} })
    expect(full(status)).toContain('Context —')
    expect(full(status)).not.toMatch(/0 turns|0 steps|0 tok|— tok\/s|cache —/u)
  })

  it('uses the actual compaction trigger for the context warning color', () => {
    const dark = createPalette('dark')
    expect(full(painted({ contextMeter: { tokens: 800_000 } }, 'dark').status)).toContain(dark.error('▤ Context 80% (800K/1M)'))
    const { status } = painted({ contextMeter: { tokens: 400_000, reservedTokens: 600_000 } }, 'dark')
    expect(full(status)).toContain(dark.error('▤ Context 40% (400K/1M)'))
  })

  it('recolors unchanged usage when the mounted policy changes or disables auto compaction', () => {
    const dark = createPalette('dark')
    const result = rows()
    const fold = createSessionMetricsMemo()
    const input = inputOf({ contextMeter: { tokens: 400_000 } })
    const policy = { state: 'known', route: 'provider/model', window: 1_000_000, tokens: 400_000, percent: 40, configuredPercent: 40 } as const
    renderStatusRows(result.rows, dark, { ...input, compaction: policy }, fold)
    expect(full(result.status)).toContain(dark.error('▤ Context 40% (400K/1M)'))
    renderStatusRows(result.rows, dark, { ...input, compaction: { ...policy, tokens: 550_000, percent: 55, configuredPercent: 55 } }, fold)
    expect(full(result.status)).toContain(dark.warning('▤ Context 40% (400K/1M)'))
    renderStatusRows(result.rows, dark, { ...input, compaction: { state: 'disabled', route: policy.route } }, fold)
    expect(full(result.status)).toContain(dark.accent('▤ Context 40% (400K/1M)'))
  })

  it('shows the configured baseline alongside usage colored by the effective check line', () => {
    const dark = createPalette('dark')
    const { status } = painted({ compactionBaselinePercent: 77,
      compaction: { state: 'known', route: 'provider/model', window: 1_000_000, tokens: 400_000, percent: 40, configuredPercent: 77 } }, 'dark')
    expect(full(status)).toContain(dark.error('▤ Context 40% (400K/1M)'))
    expect(stripVTControlCharacters(full(status))).toContain('Context 40% (400K/1M) · Compaction baseline 77%')
    expect(full(painted().status)).not.toContain('baseline')
  })

  it('distinguishes unknown context from a measured zero', () => {
    expect(full(painted({ contextMeter: {} }).status)).toContain('Context —')
    expect(full(painted({ contextWindow: undefined, contextMeter: undefined }).status)).toContain('Context —')
    expect(full(painted({ contextMeter: { tokens: 0 } }).status)).toContain('Context 0% (0/1M)')
  })

  it('cleans terminal instructions and flattens multiline labels before adding styling', () => {
    const label = 'safe\u001B]52;c;UFJPT0Y=\u0007\u001B[2Jend\nnext\tline'
    const { state, status } = painted({ title: label, sessionId: label, cwd: label, provider: label,
      model: label, preset: label, reasoningEffort: label, permissionPreset: label, gitBranch: label })
    for (const text of [state.header, full(status)]) {
      expect(text).not.toContain('\u001B')
      expect(text).toContain('safeend next line')
    }
    // The block itself is two lines; neither line may carry a raw newline or tab
    // from a label.
    for (const line of full(status).split('\n')) expect(line).not.toMatch(/[\r\t]/u)
    expect(state.header.split('\n')).toHaveLength(2)
  })

  it('splits the billed tokens into what was sent and what was generated', () => {
    const dark = createPalette('dark')
    const metrics = { turns: 2, steps: 3, tokensPerSecond: 50, totalTokens: 417_000,
      promptTokens: 324_000, outputTokens: 93_000, cacheHit: '99', contextPercent: 31, contextCompactPercent: 80 }
    const result = rows()
    renderStatusRows(result.rows, dark, inputOf(), () => metrics)
    const line = full(result.status)
    expect(line).toContain(dark.success('↑324K') + ' ' + dark.model('↓93K'))
    expect(line).toContain(dark.preset('◍ cache 99%'))
    expect(line).toContain(dark.success('⧗ 50 tok/s'))
    expect(line).toContain(dark.accent('▤ Context 31%'))
  })
})

describe('status layout', () => {
  it.each([1, 16, 32, 60, 100, 160, 240])('keeps its fixed row count at %i columns and restores fields on expansion', width => {
    for (const theme of ['plain', 'dark', 'light'] as const) {
      for (const interactionMode of ['auto', 'off'] as const) {
        const { status } = painted({ interactionMode, permissionPreset: 'danger-full-access',
          provider: '路由', model: '长模型🧑‍💻-' + 'x'.repeat(70), cwd: '/tmp/中文目录/项目', attachmentCount: 2 }, theme)
        for (const bar of [status]) {
          const before = full(bar)
          const rendered = bar.render(width)
          // The status block always occupies two lines, even when a line has no
          // field left to show: a row that appeared between repaints would shift
          // the transcript drawn above it.
          expect(rendered).toHaveLength(2)
          for (const line of rendered) expect(visibleWidth(line)).toBeLessThanOrEqual(width)
          if (theme === 'plain') for (const line of rendered) expect(line).not.toContain('\u001B')
          expect(full(bar)).toBe(before)
        }
      }
    }
  })

  it('reserves narrow-screen space for state, context and attachments beside a long model', () => {
    const { status } = painted({ model: 'long-model-' + 'x'.repeat(70), attachmentCount: 2 })
    const [identity, usage] = status.render(60)
    expect(identity).toContain('● Ready')
    // The compact field keeps the window beside the share: a percentage with
    // nothing to divide by does not say how much room is left.
    expect(usage).toContain('▤ 40% (400K/1M)')
    expect(identity).toContain('attached 2')
    // The usage line sheds its counters before the context share, which is what
    // an operator watching the window reads first.
    expect(painted({ model: 'long-model-' + 'x'.repeat(70), attachmentCount: 2 }).status.render(50)[1])
      .not.toContain('turns')
    expect(identity).not.toContain('/tmp/work')
    expect(identity).toContain('…')
  })

  it('keeps the compact baseline visible in a narrow window before the first usage sample', () => {
    const { status } = painted({ model: 'long-model-' + 'x'.repeat(70), contextMeter: {}, compactionBaselinePercent: 77 })
    const [identity, usage] = status.render(40)
    expect(identity).toContain('● Ready')
    expect(usage).toContain('▤ — · base 77%')
    for (const line of [identity!, usage!]) expect(visibleWidth(line)).toBeLessThanOrEqual(40)
  })

  it('keeps the native permission visible in a narrow running block', () => {
    const { status } = painted({ running: true, interactionMode: 'off', permissionPreset: 'workspace-write' })
    const text = status.render(60)[1]!
    expect(text).toContain('workspace-write')
    // The shortcut hints are gone: /help documents the keymap.
    expect(text).not.toContain('enter steer')
    expect(text).not.toContain('ctrl+d exit')
  })

  it('does not leave separators for absent fields', () => {
    const { status } = painted({ preset: undefined })
    for (const width of [32, 60, 100, 240]) {
      for (const line of status.render(width)) {
        expect(stripVTControlCharacters(line)).not.toMatch(/^\s*·|·\s*$|·\s*·/u)
      }
    }
    expect(full(status)).not.toContain('preset')
  })
})

describe('workspacePath', () => {
  it('abbreviates the home directory only at a full path boundary', () => {
    expect(workspacePath('/Users/me/work/repo', '/Users/me')).toBe('~/work/repo')
    expect(workspacePath('/Users/me', '/Users/me')).toBe('~')
    expect(workspacePath('/Users/me-other/repo', '/Users/me')).toBe('/Users/me-other/repo')
    expect(workspacePath('/tmp/repo', '/Users/me')).toBe('/tmp/repo')
    expect(workspacePath('C:\\Users\\me\\repo', 'C:\\Users\\me')).toBe('~\\repo')
  })
})

describe('terminalWindowTitle', () => {
  it('pairs the product with the workspace directory name', () => {
    expect(terminalWindowTitle('DeepSeek Harness', '/Users/me/work/dsh-native-tui'))
      .toBe('DeepSeek Harness · dsh-native-tui')
  })

  it('ignores a trailing separator and handles a bare root', () => {
    expect(terminalWindowTitle('dsh', '/Users/me/work/repo/')).toBe('dsh · repo')
    expect(terminalWindowTitle('dsh', '/')).toBe('dsh')
    expect(terminalWindowTitle('dsh', '')).toBe('dsh')
  })

  it('keeps the last segment of a Windows path', () => {
    expect(terminalWindowTitle('dsh', 'C:\\Users\\me\\repo')).toBe('dsh · repo')
  })

  it('flattens control characters that would truncate the OSC sequence', () => {
    // BEL terminates OSC 0, so a raw one would cut the title short.
    expect(terminalWindowTitle('dsh', '/tmp/a\u0007b')).toBe('dsh · a b')
    expect(terminalWindowTitle('d\nsh', '/tmp/repo')).toBe('d sh · repo')
    expect(terminalWindowTitle('dsh', '/tmp/a' + String.fromCharCode(0x9c) + 'b')).toBe('dsh · a b')
  })

  it('bounds the workspace label without splitting surrogate pairs', () => {
    const label = terminalWindowTitle('dsh', '/tmp/' + 'x'.repeat(80))
    expect(label).toBe('dsh · ' + 'x'.repeat(47) + '…')
    const emojiLabel = terminalWindowTitle('dsh', '/tmp/' + 'a'.repeat(46) + '🚀tail')
    expect(emojiLabel).toBe('dsh · ' + 'a'.repeat(46) + '…')
  })

  it('appends a bounded session title while retaining the workspace label', () => {
    expect(terminalWindowTitle('DeepSeek Harness', '/work/repo', 'Fix TUI login'))
      .toBe('DeepSeek Harness · Fix TUI login · repo')
    expect(terminalWindowTitle('dsh', '/work/repo', 't'.repeat(80)))
      .toBe('dsh · ' + 't'.repeat(47) + '… · repo')
    expect(terminalWindowTitle('dsh', '/work/repo', 'line\nbreak\u0007')).toBe('dsh · line break · repo')
  })

  it('evaluates dynamic StatusBar separators and caches rendered rows', () => {
    let sep = ' | '
    const bar = new StatusBar(() => sep)
    bar.setSegments([{ text: 'left' }, { text: 'right' }])
    const first = bar.render(80)
    expect(first).toEqual(['left | right'])
    expect(bar.render(80)).toBe(first)
    sep = ' · '
    expect(bar.render(80)).toEqual(['left · right'])
  })
})

describe('status field glyphs', () => {
  it('keeps every field glyph one cell wide', () => {
    // Two-cell emoji shift the row by a column and break the fixed-height
    // status block, so the row uses single-cell symbols only.
    for (const glyph of ['✦', '⌂', '⎇', '●', '◐', '▤', '↑', '↓', '◍', '⧗', '◈']) {
      expect(visibleWidth(glyph)).toBe(1)
    }
  })
})

describe('StatusBar layout', () => {
  it('places each line by its row index and keeps configured lines even when empty', () => {
    const bar = new StatusBar(' · ', { lines: 2 })
    bar.setSegments([{ text: 'top' }, { text: 'bottom', row: 1 }])
    expect(bar.render(40)).toEqual(['top', 'bottom'])
    // A line with no field still renders: the block has a fixed height.
    bar.setSegments([{ text: 'only', row: 1 }])
    expect(bar.render(40)).toEqual(['', 'only'])
  })

  it('centres each line independently and never pads past the terminal width', () => {
    const bar = new StatusBar(' · ', { lines: 2, align: 'center' })
    bar.setSegments([{ text: 'abcdef' }, { text: 'abc', row: 1 }])
    // Odd slack goes to the right, so the block stays put as the width grows.
    expect(bar.render(10)).toEqual(['  abcdef', '   abc'])
    expect(bar.render(4)).toEqual(['abc…', 'abc'])
  })

  it('centres a styled line without moving its escape sequences', () => {
    const bar = new StatusBar(' · ', { align: 'center' })
    bar.setSegments([{ text: '\u001B[2mab\u001B[22m' }])
    const line = bar.render(6)[0]!
    expect(line).toBe('  \u001B[2mab\u001B[22m')
    expect(visibleWidth(line)).toBe(4)
  })

  it('falls back to a left-aligned single line by default', () => {
    const bar = new StatusBar(' · ')
    bar.setSegments([{ text: 'a' }, { text: 'b' }])
    expect(bar.render(20)).toEqual(['a · b'])
  })
})

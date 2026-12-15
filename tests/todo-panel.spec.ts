import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { COMPLETED_LINGER_MS, TodoPanel } from '../src/ui/todo-panel.js'
import { createPalette } from '../src/ui/theme.js'

const tasks = [
  { content: 'Inspect runtime and config wiring', status: 'completed' },
  { content: 'Remove hardcoded step and call caps', status: 'completed' },
  { content: 'Wire optional runtime limits in config', status: 'completed' },
  { content: 'Run targeted cargo tests', status: 'in_progress' },
  { content: 'Update the release notes', status: 'in_progress' },
  { content: 'Verify the checklist', status: 'pending' },
  { content: 'Publish the result', status: 'pending' },
]

const panel = (value: unknown, theme: 'plain' | 'dark' = 'plain', width = 100): string[] => {
  const strip = new TodoPanel(createPalette(theme))
  strip.setTodos(value)
  strip.setRunning(true)
  return strip.render(width)
}
const plain = (rows: readonly string[]): string[] => rows.map(row => stripTerminalSequences(row))

describe('fixed todo strip', () => {
  it('stays hidden until the list has work left', () => {
    expect(panel(undefined)).toEqual([])
    expect(panel([])).toEqual([])
    expect(panel([{ content: 'bad', status: 'blocked' }])).toEqual([])
    expect(panel({ todos: [] })).toEqual([])
    // Queued work still describes the running turn even before the model marks
    // a task in progress.
    expect(plain(panel([{ content: 'pending only', status: 'pending' }])))
      .toEqual(['• Todo 0/1 steps', '  ○ pending only'])
  })

  it('shows only while a turn is running', () => {
    const strip = new TodoPanel(createPalette('plain'))
    strip.setTodos([{ content: 'active', status: 'in_progress' }])
    expect(strip.render(100)).toEqual([])
    expect(strip.setRunning(true)).toBe(true)
    expect(strip.render(100)).toEqual(['• Todo 0/1 steps', '  ● active'])
    expect(strip.setRunning(false)).toBe(true)
    expect(strip.render(100)).toEqual([])
    expect(strip.setRunning(false)).toBe(false)
  })

  it('keeps queued work visible while the turn runs and hides it when the turn settles', () => {
    const strip = new TodoPanel(createPalette('plain'))
    strip.setTodos([{ content: 'done', status: 'completed' }, { content: 'next', status: 'pending' }])
    expect(strip.render(100)).toEqual([])
    strip.setRunning(true)
    expect(plain(strip.render(100))).toEqual(['• Todo 1/2 steps', '  √ done', '  ○ next'])
    strip.setRunning(false)
    expect(strip.render(100)).toEqual([])
  })

  it('renders every task in written order, keeping completed items in place', () => {
    expect(plain(panel(tasks))).toEqual([
      '• Todo 3/7 steps',
      '  √ Inspect runtime and config wiring',
      '  √ Remove hardcoded step and call caps',
      '  √ Wire optional runtime limits in config',
      '  ● Run targeted cargo tests',
      '  ● Update the release notes',
      '  ○ Verify the checklist',
      '  ○ Publish the result',
    ])
  })

  it('keeps completed work in the strip in its written position', () => {
    const rows = plain(panel([
      { content: 'done', status: 'completed' },
      { content: 'active', status: 'in_progress' },
      { content: 'later', status: 'pending' },
    ]))
    expect(rows).toEqual(['• Todo 1/3 steps', '  √ done', '  ● active', '  ○ later'])
  })

  it('shows long lists in full without folding active, queued or completed work', () => {
    const many = Array.from({ length: 260 }, (_, index) => ({
      content: 'Task ' + index,
      status: index < 150 ? 'completed' : index < 170 ? 'in_progress' : 'pending',
    }))
    const rows = panel(many)
    expect(rows).toHaveLength(261)
    expect(rows[0]).toBe('• Todo 150/260 steps')
    expect(rows[1]).toBe('  √ Task 0')
    expect(rows[150]).toBe('  √ Task 149')
    expect(rows[151]).toBe('  ● Task 150')
    expect(rows[171]).toBe('  ○ Task 170')
    expect(rows[260]).toBe('  ○ Task 259')
    expect(rows.join('\n')).not.toContain('more step')
    expect(rows.join('\n')).not.toContain('preview limit')
  })

  it('keeps long task text until the terminal width clips it', () => {
    const long = '步骤'.repeat(200) + 'END'
    const wide = panel([{ content: long, status: 'in_progress' }], 'plain', 2000)
    expect(wide).toEqual(['• Todo 0/1 steps', '  ● ' + long])
    expect(wide.join('\n')).not.toContain('…')
  })

  it('colours the heading and task markers in the active palette', () => {
    const palette = createPalette('dark')
    const strip = new TodoPanel(palette)
    strip.setTodos([
      { content: 'done', status: 'completed' },
      { content: 'active', status: 'in_progress' },
      { content: 'later', status: 'pending' },
    ])
    strip.setRunning(true)
    const raw = strip.render(100).join('\n')
    expect(raw).toContain(palette.dim('• ') + palette.bold('Todo') + palette.dim(' 1/3 steps'))
    expect(raw).toContain('  ' + palette.success('√ ') + palette.dim('done'))
    expect(raw).toContain('  ' + palette.warning('● ') + palette.bold(palette.warning('active')))
    expect(raw).toContain('  ' + palette.dim('○ later'))
  })

  it('reports a change only when the snapshot differs', () => {
    const strip = new TodoPanel(createPalette('plain'))
    expect(strip.setTodos([])).toBe(false)
    expect(strip.setTodos([{ content: 'active', status: 'in_progress' }])).toBe(true)
    expect(strip.setTodos([{ content: 'active', status: 'in_progress' }])).toBe(false)
    expect(strip.setTodos([{ content: 'active', status: 'completed' }])).toBe(true)
  })

  it('clips every row to the terminal width', () => {
    for (const width of [1, 12, 32, 120]) {
      const rows = panel(tasks, 'plain', width)
      expect(rows.every(row => visibleWidth(row) <= width)).toBe(true)
    }
    expect(panel(tasks, 'plain', 1)).toHaveLength(8)
    expect(panel(tasks, 'plain', 120)).toHaveLength(8)
  })

  it('reuses rendered rows until the width, list, visibility or theme invalidates', () => {
    const strip = new TodoPanel(createPalette('plain'))
    strip.setTodos(tasks)
    strip.setRunning(true)
    const wide = strip.render(120)
    expect(strip.render(120)).toBe(wide)
    const narrow = strip.render(60)
    expect(narrow).not.toBe(wide)
    expect(strip.render(60)).toBe(narrow)
    strip.invalidate()
    expect(strip.render(60)).not.toBe(narrow)
    strip.setTodos([{ content: 'new work', status: 'in_progress' }])
    expect(strip.render(60).join('\n')).toContain('new work')
    strip.setRunning(false)
    expect(strip.render(60)).toEqual([])
    strip.setRunning(true)
    expect(strip.render(60).join('\n')).toContain('new work')
  })

  it('escapes control sequences in model-provided task text', () => {
    const unsafe = 'evil \x1b]52;c;Y2xpcA==\x07 first\nsecond'
    const raw = panel([{ content: unsafe, status: 'in_progress' }], 'plain').join('\n')
    expect(raw).not.toContain('\x1b]52')
    expect(raw).toContain('\\x1b]52')
    expect(raw).toContain('first second')
  })
describe('completed todo strip', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('shows the final count for a moment, then hides', () => {
    const requestRender = vi.fn()
    const strip = new TodoPanel(createPalette('plain'), requestRender)
    strip.setTodos([{ content: 'a', status: 'in_progress' }, { content: 'b', status: 'pending' }])
    strip.setRunning(true)
    expect(strip.render(100)).toEqual(['• Todo 0/2 steps', '  ● a', '  ○ b'])
    strip.setTodos([{ content: 'a', status: 'completed' }, { content: 'b', status: 'completed' }])
    expect(strip.render(100)).toEqual(['• Todo 2/2 steps', '  √ a', '  √ b'])
    vi.advanceTimersByTime(COMPLETED_LINGER_MS)
    expect(requestRender).toHaveBeenCalledTimes(1)
    expect(strip.render(100)).toEqual([])
  })

  it('hides immediately when the turn ends', () => {
    const requestRender = vi.fn()
    const strip = new TodoPanel(createPalette('plain'), requestRender)
    strip.setRunning(true)
    strip.setTodos([{ content: 'a', status: 'completed' }])
    expect(strip.render(100)).toEqual(['• Todo 1/1 steps', '  √ a'])
    strip.setRunning(false)
    expect(strip.render(100)).toEqual([])
    vi.advanceTimersByTime(COMPLETED_LINGER_MS)
    expect(requestRender).not.toHaveBeenCalled()
  })

  it('cancels the linger when work resumes', () => {
    const strip = new TodoPanel(createPalette('plain'))
    strip.setRunning(true)
    strip.setTodos([{ content: 'a', status: 'completed' }])
    strip.setTodos([{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }])
    expect(strip.render(100)).toEqual(['• Todo 1/2 steps', '  √ a', '  ● b'])
    vi.advanceTimersByTime(COMPLETED_LINGER_MS)
    expect(strip.render(100)).toEqual(['• Todo 1/2 steps', '  √ a', '  ● b'])
  })

  it('does not linger over a completed snapshot that predates the running turn', () => {
    const requestRender = vi.fn()
    const strip = new TodoPanel(createPalette('plain'), requestRender)
    // Attaching to a stored Session can expose the prior turn's completed list
    // before the next turn starts. That is history, not a fresh completion.
    strip.setTodos([{ content: 'old work', status: 'completed' }])
    strip.setRunning(true)
    expect(strip.render(100)).toEqual([])
    vi.advanceTimersByTime(COMPLETED_LINGER_MS)
    expect(requestRender).not.toHaveBeenCalled()
  })

  it('does not rearm the completed linger for an unchanged snapshot', () => {
    const requestRender = vi.fn()
    const strip = new TodoPanel(createPalette('plain'), requestRender)
    const done = [{ content: 'a', status: 'completed' }]
    strip.setRunning(true)
    strip.setTodos(done)
    vi.advanceTimersByTime(COMPLETED_LINGER_MS)
    expect(strip.render(100)).toEqual([])
    expect(strip.setTodos(done)).toBe(false)
    expect(strip.render(100)).toEqual([])
    vi.advanceTimersByTime(COMPLETED_LINGER_MS)
    expect(requestRender).toHaveBeenCalledTimes(1)
  })
})
})

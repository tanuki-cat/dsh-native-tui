import { Spacer, Text, TuiAltScreen, stripTerminalSequences } from '@earendil-works/pi-tui'
import { describe, expect, it, onTestFinished } from 'vitest'
import { createFullscreenLayout } from '../src/ui/app-lifecycle.js'
import { FullscreenDock, MAX_DOCK_ROWS, fullscreenDockBudget } from '../src/ui/fullscreen-dock.js'
import { GoalPanel } from '../src/ui/goal-panel.js'
import { PromptEditor } from '../src/ui/prompt-editor.js'
import { StatusBar } from '../src/ui/status-bar.js'
import { TodoPanel } from '../src/ui/todo-panel.js'
import { TranscriptBody } from '../src/ui/transcript-body.js'
import { WaitStatusLine } from '../src/ui/waiting.js'
import { createPalette, editorTheme } from '../src/ui/theme.js'

const palette = createPalette('plain')

class FakeTerminal {
  columns = 120
  rows = 24
  kittyProtocolActive = false
  onInput: ((data: string) => void) | undefined
  start(onInput: (data: string) => void): void { this.onInput = onInput }
  stop(): void { this.onInput = undefined }
  async drainInput(): Promise<void> {}
  write(): void {}
  moveBy(): void {}
  hideCursor(): void {}
  showCursor(): void {}
  clearLine(): void {}
  clearFromCursor(): void {}
  clearScreen(): void {}
  setTitle(): void {}
  setProgress(): void {}
  setProgramStatus(): void {}
}

const many = (count: number) => Array.from({ length: count }, (_, index) => ({
  content: 'Task ' + String(index + 1),
  status: index === 0 ? 'in_progress' : index < 4 ? 'completed' : 'pending',
}))

function build(rows: number) {
  const terminal = new FakeTerminal()
  terminal.rows = rows
  const tui = new TuiAltScreen(terminal as never, false, undefined, { mouse: true })
  onTestFinished(() => { tui.stop() })
  const todoPanel = new TodoPanel(palette, () => { tui.requestRender() })
  todoPanel.setTodos(many(30))
  todoPanel.setRunning(true)
  const goalPanel = new GoalPanel(palette)
  const dock = new FullscreenDock(palette, goalPanel, todoPanel, () => terminal.rows, () => { tui.requestRender() })
  const editor = new PromptEditor(tui, editorTheme(palette), palette.autocompleteSelection, palette.dialogBand)
  editor.placeholder = 'Ask DeepSeek Harness to do anything'
  const waitStatus = new WaitStatusLine(palette)
  waitStatus.setText('Working (1s · esc to interrupt)')
  const status = new StatusBar(() => ' · ', { lines: 2, align: 'center' })
  status.setSegments([{ text: '● Ready' }, { text: 'context 12%', row: 1 }])
  const header = new Text('DeepSeek Harness\nnative-tui-session-id', 0, 0)
  tui.setLayoutRoot(createFullscreenLayout({
    header,
    headerGap: new Spacer(1),
    transcript: new TranscriptBody(new Text('transcript row', 0, 0)),
    composerGap: new Spacer(1),
    dock,
    waitStatus,
    editor,
    status,
  }))
  tui.setFocus(editor)
  tui.start()
  tui.renderNow()
  return { terminal, tui, todoPanel, goalPanel, dock, editor, screen: () => tui.getScreenLines().map(stripTerminalSequences) }
}

describe('fullscreen dock budget', () => {
  it('keeps room for critical chrome and caps very tall terminals', () => {
    expect(fullscreenDockBudget(24)).toBe(10)
    expect(fullscreenDockBudget(30)).toBe(16)
    expect(fullscreenDockBudget(16)).toBe(3)
    expect(fullscreenDockBudget(12)).toBe(3)
    expect(fullscreenDockBudget(11)).toBe(0)
    expect(fullscreenDockBudget(100)).toBe(MAX_DOCK_ROWS)
  })

  it('shows an overflow hint and scrolls the combined dock', () => {
    const goal = new GoalPanel(palette)
    goal.setGoal({ objective: 'Keep the release moving', phase: 'active', roundsStarted: 1, maxGoalRounds: 256, activation: 'armed' })
    const todo = new TodoPanel(palette)
    todo.setTodos(many(30))
    todo.setRunning(true)
    const dock = new FullscreenDock(palette, goal, todo, () => 24)
    const first = dock.render(100)
    expect(first).toHaveLength(10)
    expect(first.join('\n')).toContain('Keep the release moving')
    expect(first.at(-1)).toContain('scroll')
    expect(dock.hasOverflow).toBe(true)
    expect(dock.scrollBy(20)).toBe(true)
    expect(dock.scrollBy(20)).toBe(true)
    const second = dock.render(100)
    expect(second.join('\n')).toContain('Task 30')
    expect(dock.scrollBy(20)).toBe(false)
    expect(dock.handleMouse({ type: 'wheel', button: 'none', x: 1, y: 1, screenX: 1, screenY: 1,
      width: 100, height: 10, shift: false, alt: false, ctrl: false, wheelDelta: -3 })?.handled).toBe(true)
    expect(dock.scrollOffset).toBeLessThan(30)
    dock.reset()
    expect(dock.scrollOffset).toBe(0)
  })
})

describe('fullscreen layout dock', () => {
  it.each([24, 16, 12])('keeps prompt, working row and status bar visible at %i rows with 30 todos', rows => {
    const { screen, dock } = build(rows)
    const lines = screen()
    expect(lines.join('\n')).toContain('Ask DeepSeek Harness to do anything')
    expect(lines.join('\n')).toContain('Working (1s · esc to interrupt)')
    expect(lines.join('\n')).toContain('Ready')
    expect(lines.join('\n')).toContain('scroll')
    expect(dock.hasOverflow).toBe(true)
  })

  it('keeps 12 todos fully visible on a 30-row fullscreen terminal', () => {
    const { terminal, tui, todoPanel, screen } = build(30)
    todoPanel.setTodos(Array.from({ length: 12 }, (_, index) => ({ content: 'Row ' + String(index + 1), status: index === 0 ? 'in_progress' : 'pending' })))
    terminal.rows = 30
    tui.renderNow()
    const text = screen().join('\n')
    expect(text).toContain('• Todo 0/12 steps')
    expect(text).toContain('Row 12')
    expect(text).not.toContain('scroll')
  })

  it('scrolls the dock on a wheel event over its hint row instead of the transcript', () => {
    const { terminal, tui, screen } = build(24)
    const before = screen()
    const hintRow = before.findIndex(line => line.includes('scroll'))
    expect(hintRow).toBeGreaterThan(0)
    terminal.onInput?.('\x1b[<65;2;' + String(hintRow + 1) + 'M')
    tui.renderNow()
    const after = screen().join('\n')
    expect(after).toContain('2–10 of 31 lines')
    expect(after).not.toContain('• Todo 0/30 steps')
    expect(after).toContain('scroll')
  })

  it('shares a short dock between a long goal and a long todo list without pushing chrome', () => {
    const { tui, goalPanel, dock, screen } = build(16)
    goalPanel.setGoal({
      objective: 'A very long blocked goal objective '.repeat(10),
      phase: 'blocked',
      roundsStarted: 1,
      maxGoalRounds: 1,
      activation: 'armed',
      blockedReason: { message: 'Waiting for input '.repeat(10) },
    })
    tui.renderNow()
    const text = screen().join('\n')
    expect(text).toContain('Goal blocked')
    expect(text).toContain('Working (1s · esc to interrupt)')
    expect(text).toContain('Ask DeepSeek Harness to do anything')
    expect(text).toContain('Ready')
    expect(text).toContain('scroll')
    expect(dock.hasOverflow).toBe(true)
  })
})

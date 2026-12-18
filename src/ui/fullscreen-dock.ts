/**
 * Bounded fullscreen dock for the Goal and Todo strips.
 *
 * The fullscreen layout gives the dock a row budget derived from the terminal
 * height, so a long checklist cannot squeeze the prompt, wait row or status bar
 * off the screen. Excess rows scroll inside the dock and leave one always-visible
 * overflow hint. Main-screen keeps rendering both strips in full without this
 * wrapper.
 *
 * @module dsh-native-tui/ui/fullscreen-dock
 */

import {
  stripTerminalSequences,
  truncateToWidth,
  type Component,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@earendil-works/pi-tui'
import type { GoalPanel } from './goal-panel.js'
import type { TodoPanel } from './todo-panel.js'
import type { Palette } from './theme.js'

/** Rows always kept for input, waiting status, status bar, the composer gap and one transcript row. */
const CRITICAL_CHROME_ROWS = 8

/** Nominal rows above the transcript: header (2), header gap (1) and top spacing (1). */
const TOP_CHROME_ROWS = 4

/** Extra transcript rows a dock keeps when the terminal has room for them. */
const TRANSCRIPT_RESERVE = 2

/** Smallest dock that still shows a heading, one row and the overflow hint. */
export const MIN_DOCK_ROWS = 3

/** Upper bound for the dock, so a tall terminal still keeps a useful transcript. */
export const MAX_DOCK_ROWS = 18

/** Below this height the dock yields all its rows to critical chrome. */
const MIN_DOCK_TERMINAL_ROWS = 12

/**
 * Visible row budget for the fullscreen Goal/Todo dock.
 *
 * The formula keeps the editor (3 rows), wait row (1), status bar (2),
 * composer gap (1) and one transcript row (1) intact, and adds a small
 * transcript reserve. Above the nominal top chrome the dock may use up to
 * {@link MAX_DOCK_ROWS} rows; below 12 terminal rows it hides completely so
 * critical chrome cannot be clipped.
 * @param terminalRows - current terminal height in rows.
 * @returns maximum rows the dock may render.
 */
export function fullscreenDockBudget(terminalRows: number): number {
  if (!Number.isFinite(terminalRows) || terminalRows < MIN_DOCK_TERMINAL_ROWS) return 0
  const available = Math.floor(terminalRows) - CRITICAL_CHROME_ROWS - TOP_CHROME_ROWS - TRANSCRIPT_RESERVE
  return Math.max(MIN_DOCK_ROWS, Math.min(available, MAX_DOCK_ROWS))
}

/** Goal and Todo rows in one viewport with wheel and keyboard scrolling. */
export class FullscreenDock implements Component {
  private offset = 0
  private lineCount = 0
  private budget = 0

  constructor(
    private readonly palette: Palette,
    private readonly goalPanel: GoalPanel,
    private readonly todoPanel: TodoPanel,
    private readonly terminalRows: () => number,
    private readonly requestRender: () => void = () => {},
  ) {}

  /** First visible content row in the combined Goal+Todo list. */
  get scrollOffset(): number { return this.offset }

  /** Forget the scroll position when the Session (and its dock content) changes. */
  reset(): void { this.offset = 0 }

  /** Whether the last render had more rows than the dock budget. */
  get hasOverflow(): boolean { return this.lineCount > this.budget }

  /**
   * Scroll the dock by logical lines.
   * @param lines - negative rows scroll up, positive rows scroll down.
   * @returns whether the visible window moved.
   */
  scrollBy(lines: number): boolean {
    const delta = Math.trunc(lines)
    if (!Number.isFinite(delta) || delta === 0) return false
    const body = Math.max(1, this.budget - 1)
    const maximum = Math.max(0, this.lineCount - body)
    const next = Math.max(0, Math.min(maximum, this.offset + delta))
    if (next === this.offset) return false
    this.offset = next
    this.requestRender()
    return true
  }

  render(width: number): string[] {
    const budget = fullscreenDockBudget(this.terminalRows())
    this.budget = budget
    if (budget <= 0) {
      this.lineCount = 0
      this.offset = 0
      return []
    }
    const lines = [...this.goalPanel.render(width), ...this.todoPanel.render(width)]
    this.lineCount = lines.length
    if (lines.length <= budget) {
      this.offset = 0
      return lines
    }
    const body = budget - 1
    const maximum = Math.max(0, lines.length - body)
    this.offset = Math.max(0, Math.min(this.offset, maximum))
    const visible = lines.slice(this.offset, this.offset + body)
    return [...visible, this.overflowHint(width, this.offset, body, lines.length)]
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== 'wheel') return undefined
    if (!this.hasOverflow) return undefined
    const delta = event.wheelDelta ?? 0
    if (delta === 0) return undefined
    this.scrollBy(delta)
    return { handled: true, render: true }
  }

  invalidate(): void {}

  /** One dim row that always names the visible range and how to scroll the rest. */
  private overflowHint(width: number, offset: number, body: number, total: number): string {
    const last = Math.min(total, offset + body)
    const text = '  ↕ ' + String(offset + 1) + '–' + String(last) + ' of ' + String(total)
      + ' lines · scroll (wheel / alt+↑↓)'
    const clipped = truncateToWidth(this.palette.dim(text), Math.max(0, width), '…')
    return this.palette.plain ? stripTerminalSequences(clipped) : clipped
  }
}

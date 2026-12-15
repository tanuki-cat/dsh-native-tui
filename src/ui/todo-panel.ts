/**
 * Fixed checklist summary above the prompt: what the Session is working on now
 * and what comes next, while a turn is running and the list still has work left.
 *
 * @module dsh-native-tui/ui/todo-panel
 */

import { stripTerminalSequences, truncateToWidth, type Component } from '@earendil-works/pi-tui'
import type { Palette } from './theme.js'
import { todoItems, todoRow, type TodoEntry } from './todo-card.js'
import { activityHeading } from './waiting.js'

/** How long an all-completed list stays visible before the strip hides. */
export const COMPLETED_LINGER_MS = 2_000

/** Whether two snapshots would render the same strip. */
function sameTasks(left: readonly TodoEntry[], right: readonly TodoEntry[]): boolean {
  return left.length === right.length
    && left.every((task, index) => task.content === right[index]?.content && task.status === right[index]?.status)
}

/**
 * Render the current todo list as a fixed block above the prompt.
 *
 * The whole current list is rendered in the order the model wrote it, with
 * completed work kept in place rather than dropped or moved to the bottom.
 * Nothing is folded behind a count or expansion hint: queued work stays
 * visible before the model marks a task `in_progress`, and a list that just
 * became fully completed while the turn is running keeps its final count and
 * checked rows for a moment, then leaves.
 */
export class TodoPanel implements Component {
  private tasks: readonly TodoEntry[] = []
  private running = false
  private completed = false
  private timer: ReturnType<typeof setTimeout> | undefined
  /** Rendered rows for (tasks, width, palette); cleared on any state or theme change. */
  private cachedWidth = -1
  private cachedLines: string[] | undefined

  constructor(
    private readonly palette: Palette,
    private readonly requestRender: () => void = () => {},
  ) {}

  /**
   * Replace the list the strip renders.
   * @param value - `todos` projection value; anything but a whole-list snapshot hides the strip.
   * @returns whether the rendered strip changed.
   */
  setTodos(value: unknown): boolean {
    const tasks = todoItems(value) ?? []
    if (sameTasks(this.tasks, tasks)) return false
    this.invalidateCache()
    this.tasks = tasks
    // A snapshot that was already complete when the turn was idle (for example
    // the lingering projection after attaching to a stored Session) is history,
    // not a completion that just happened in this turn.
    this.completed = this.running && tasks.length > 0 && tasks.every(task => task.status === 'completed')
    if (this.completed) this.scheduleHide()
    else this.clearTimer()
    return true
  }

  /**
   * Show the strip only while a turn is running.
   *
   * A settled turn turns its working row into a receipt, and the last todo
   * write may still say `in_progress`: repeating that plan above the receipt
   * would claim work that has already stopped. The completion linger ends with
   * the turn for the same reason.
   * @param running - whether a turn is currently running.
   * @returns whether the strip's visibility changed.
   */
  setRunning(running: boolean): boolean {
    if (this.running === running) return false
    this.invalidateCache()
    this.running = running
    if (!running) {
      this.completed = false
      this.clearTimer()
    }
    return true
  }

  render(width: number): string[] {
    if (!this.running || this.tasks.length === 0) return []
    if (this.cachedLines !== undefined && this.cachedWidth === width) return this.cachedLines
    const active = this.tasks.filter(task => task.status === 'in_progress')
    const pending = this.tasks.filter(task => task.status === 'pending')
    if (active.length === 0 && pending.length === 0) {
      // A list that just finished keeps its count and checked rows for one beat, then leaves.
      if (!this.completed) return []
      return this.store(width, this.clip(this.rows(), width))
    }
    const completed = this.tasks.filter(task => task.status === 'completed').length
    return this.store(width, this.clip(this.rows(String(completed)), width))
  }

  invalidate(): void { this.invalidateCache() }

  private store(width: number, lines: string[]): string[] {
    this.cachedWidth = width
    this.cachedLines = lines
    return lines
  }

  private invalidateCache(): void {
    this.cachedWidth = -1
    this.cachedLines = undefined
  }

  /** Heading followed by every task row in written order, sharing the card's markers. */
  private rows(done = String(this.tasks.length)): string[] {
    const rows = [activityHeading('Todo', this.palette, ' ' + done + '/' + String(this.tasks.length) + ' steps')]
    for (const task of this.tasks) rows.push('  ' + todoRow(task, this.palette))
    return rows
  }

  /** Hide the completion count after one short beat and repaint the frame without it. */
  private scheduleHide(): void {
    this.clearTimer()
    const timer = setTimeout(() => {
      this.timer = undefined
      this.completed = false
      this.invalidateCache()
      this.requestRender()
    }, COMPLETED_LINGER_MS)
    timer.unref?.()
    this.timer = timer
  }

  private clearTimer(): void {
    if (this.timer === undefined) return
    clearTimeout(this.timer)
    this.timer = undefined
  }

  /** Clip every row to the terminal width and flatten styling for the plain theme. */
  private clip(rows: readonly string[], width: number): string[] {
    const safe = Math.max(0, width)
    return rows.map(row => {
      const clipped = truncateToWidth(row, safe, '…')
      return this.palette.plain ? stripTerminalSequences(clipped) : clipped
    })
  }
}

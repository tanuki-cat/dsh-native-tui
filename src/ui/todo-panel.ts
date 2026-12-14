/**
 * Fixed checklist summary above the prompt: what the Session is working on now
 * and what comes next, while a turn is running and the list still has work left.
 *
 * @module dsh-native-tui/ui/todo-panel
 */

import { stripTerminalSequences, truncateToWidth, type Component } from '@earendil-works/pi-tui'
import type { Palette } from './theme.js'
import { toolLabel } from './tool-output.js'
import { moreSteps, todoItems, type TodoEntry } from './todo-card.js'
import { activityHeading } from './waiting.js'

/** Task rows the strip shows before folding the rest into one dim row. */
const MAX_TASKS = 3

/** Characters one task row keeps; the terminal width clips it further. */
const TASK_CHARS = 160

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
 * Only the work still in flight is repeated here: the transcript card keeps
 * the full history, while this strip stays inside a few rows and lists the
 * in-progress tasks first. Queued work stays visible before the model marks a
 * task `in_progress`, so a plan cannot vanish mid-turn; a list that just became
 * fully completed while the turn is running keeps its final count for a
 * moment, then leaves.
 */
export class TodoPanel implements Component {
  private tasks: readonly TodoEntry[] = []
  private running = false
  private completed = false
  private timer: ReturnType<typeof setTimeout> | undefined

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
    this.running = running
    if (!running) {
      this.completed = false
      this.clearTimer()
    }
    return true
  }

  render(width: number): string[] {
    if (!this.running || this.tasks.length === 0) return []
    const active = this.tasks.filter(task => task.status === 'in_progress')
    const pending = this.tasks.filter(task => task.status === 'pending')
    if (active.length === 0 && pending.length === 0) {
      // A list that just finished keeps its count for one beat, then leaves.
      if (!this.completed) return []
      return this.clip([activityHeading('Todo', this.palette, ' ' + String(this.tasks.length) + '/' + String(this.tasks.length) + ' steps')], width)
    }
    const completed = this.tasks.filter(task => task.status === 'completed').length
    const shown = [...active, ...pending].slice(0, MAX_TASKS)
    const hidden = active.length + pending.length - shown.length
    const rows = [activityHeading('Todo', this.palette, ' ' + String(completed) + '/' + String(this.tasks.length) + ' steps')]
    for (const task of shown) rows.push('  ' + this.taskRow(task))
    if (hidden > 0) rows.push('  ' + this.palette.dim('… ' + moreSteps(hidden)))
    return this.clip(rows, width)
  }

  invalidate(): void {}

  /** One in-flight or upcoming task; completed work stays in the transcript card. */
  private taskRow(task: TodoEntry): string {
    const content = toolLabel(task.content, TASK_CHARS)
    return task.status === 'in_progress'
      ? this.palette.warning('● ') + this.palette.bold(this.palette.warning(content))
      : this.palette.dim('○ ' + content)
  }

  /** Hide the completion count after one short beat and repaint the frame without it. */
  private scheduleHide(): void {
    this.clearTimer()
    const timer = setTimeout(() => {
      this.timer = undefined
      this.completed = false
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

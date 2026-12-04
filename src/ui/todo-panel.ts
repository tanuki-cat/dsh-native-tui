/**
 * Fixed checklist summary above the prompt: what the Session is working on now
 * and what comes next, while a turn is running and at least one todo is in progress.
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

/** Whether two snapshots would render the same strip. */
function sameTasks(left: readonly TodoEntry[], right: readonly TodoEntry[]): boolean {
  return left.length === right.length
    && left.every((task, index) => task.content === right[index]?.content && task.status === right[index]?.status)
}

/**
 * Render the current todo list as a fixed block above the prompt.
 *
 * Only the work still in flight is repeated here: the transcript card keeps
 * the full history, while this strip stays inside a few rows and always keeps
 * the in-progress task visible by listing those first.
 */
export class TodoPanel implements Component {
  private tasks: readonly TodoEntry[] = []
  private running = false

  constructor(private readonly palette: Palette) {}

  /**
   * Replace the list the strip renders.
   * @param value - `todos` projection value; anything but a whole-list snapshot hides the strip.
   * @returns whether the rendered strip changed.
   */
  setTodos(value: unknown): boolean {
    const tasks = todoItems(value) ?? []
    if (sameTasks(this.tasks, tasks)) return false
    this.tasks = tasks
    return true
  }

  /**
   * Show the strip only while a turn is running.
   *
   * A settled turn turns its working row into a receipt, and the last todo
   * write may still say `in_progress`: repeating that plan above the receipt
   * would claim work that has already stopped.
   * @param running - whether a turn is currently running.
   * @returns whether the strip's visibility changed.
   */
  setRunning(running: boolean): boolean {
    if (this.running === running) return false
    this.running = running
    return true
  }

  render(width: number): string[] {
    const active = this.tasks.filter(task => task.status === 'in_progress')
    if (!this.running || active.length === 0) return []
    const completed = this.tasks.filter(task => task.status === 'completed').length
    const pending = this.tasks.filter(task => task.status === 'pending')
    const shown = [...active, ...pending].slice(0, MAX_TASKS)
    const hidden = active.length + pending.length - shown.length
    const rows = [activityHeading('Todo', this.palette, ' ' + String(completed) + '/' + String(this.tasks.length) + ' steps')]
    for (const task of shown) rows.push('  ' + this.taskRow(task))
    if (hidden > 0) rows.push('  ' + this.palette.dim('… ' + moreSteps(hidden)))
    const safe = Math.max(0, width)
    return rows.map(row => {
      const clipped = truncateToWidth(row, safe, '…')
      return this.palette.plain ? stripTerminalSequences(clipped) : clipped
    })
  }

  invalidate(): void {}

  /** One in-flight or upcoming task; completed work stays in the transcript card. */
  private taskRow(task: TodoEntry): string {
    const content = toolLabel(task.content, TASK_CHARS)
    return task.status === 'in_progress'
      ? this.palette.warning('● ') + this.palette.bold(this.palette.warning(content))
      : this.palette.dim('○ ' + content)
  }
}

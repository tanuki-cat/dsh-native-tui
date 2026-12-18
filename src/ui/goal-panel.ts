/**
 * Fixed goal summary above the prompt: the durable objective and its lifecycle
 * state while the Session owns a goal.
 *
 * @module dsh-native-tui/ui/goal-panel
 */

import { stripTerminalSequences, truncateToWidth, type Component } from '@earendil-works/pi-tui'
import type { Palette } from './theme.js'
import { toolLabel } from './tool-output.js'
import { activityHeading } from './waiting.js'

/** Characters kept from the objective before the terminal clips the row. */
const OBJECTIVE_CHARS = 160

/** The durable lifecycle phase delivered by the goal service. */
export type GoalPanelPhase = 'active' | 'paused' | 'blocked' | 'complete'

/** Process-local permission for the goal-round driver to continue. */
export type GoalPanelActivation = 'armed' | 'disarmed'

/** The goal fields the fixed strip displays. */
export interface GoalPanelValue {
  readonly objective: string
  readonly phase: GoalPanelPhase
  readonly roundsStarted: number
  readonly maxGoalRounds: number
  readonly activation?: GoalPanelActivation
  readonly blockedReason?: { readonly code?: string; readonly message: string }
}

const PHASES: ReadonlySet<string> = new Set(['active', 'paused', 'blocked', 'complete'])

/** Read one goal view without trusting fields that could be missing or malformed. */
export function goalPanelValue(value: unknown): GoalPanelValue | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (typeof record.objective !== 'string' || typeof record.phase !== 'string' || !PHASES.has(record.phase)) return undefined
  if (typeof record.roundsStarted !== 'number' || !Number.isFinite(record.roundsStarted)) return undefined
  if (typeof record.maxGoalRounds !== 'number' || !Number.isFinite(record.maxGoalRounds)) return undefined
  const activation = record.activation === 'armed' || record.activation === 'disarmed' ? record.activation : undefined
  const reason = record.blockedReason
  let blockedReason: GoalPanelValue['blockedReason']
  if (reason !== null && typeof reason === 'object' && !Array.isArray(reason)) {
    const entry = reason as Record<string, unknown>
    if (typeof entry.message === 'string') {
      blockedReason = { message: entry.message, ...(typeof entry.code === 'string' ? { code: entry.code } : {}) }
    }
  }
  return {
    objective: record.objective,
    phase: record.phase as GoalPanelPhase,
    roundsStarted: record.roundsStarted,
    maxGoalRounds: record.maxGoalRounds,
    ...(activation === undefined ? {} : { activation }),
    ...(blockedReason === undefined ? {} : { blockedReason }),
  }
}

/** Whether two normalized views would render the same strip. */
function sameGoal(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (left === undefined || right === undefined) return false
  const a = JSON.stringify(left)
  const b = JSON.stringify(right)
  return a === b
}

/**
 * Render the Session's durable goal as a small fixed block above the prompt.
 *
 * The strip is read-only: lifecycle mutations stay with the Host `/goal`
 * command. It stays visible outside a turn (unlike the todo strip) and hides
 * for a complete or absent goal.
 */
export class GoalPanel implements Component {
  private goal: GoalPanelValue | undefined

  constructor(private readonly palette: Palette) {}

  /**
   * Replace the goal the strip renders.
   * @param value - a GoalView from the Host goal service, or a malformed/absent value.
   * @returns whether the rendered strip changed.
   */
  setGoal(value: unknown): boolean {
    const next = goalPanelValue(value)
    if (sameGoal(this.goal, next)) return false
    this.goal = next
    return true
  }

  render(width: number): string[] {
    const goal = this.goal
    if (goal === undefined || goal.phase === 'complete') return []
    const phase = goal.phase === 'active' && goal.activation === 'disarmed' ? 'active (disarmed)' : goal.phase
    const heading = activityHeading('Goal ' + phase, this.palette, ' · ' + String(goal.roundsStarted) + '/' + String(goal.maxGoalRounds) + ' auto-continuation rounds', goal.phase === 'blocked')
    const rows = [heading, '  ' + this.palette.bold(toolLabel(goal.objective, OBJECTIVE_CHARS))]
    if (goal.phase === 'blocked' && goal.blockedReason !== undefined) {
      rows.push('  ' + this.palette.warning(toolLabel(goal.blockedReason.message, OBJECTIVE_CHARS)))
    }
    return this.clip(rows, width)
  }

  invalidate(): void {}

  /** Clip every row to the terminal width and flatten styling for the plain theme. */
  private clip(rows: readonly string[], width: number): string[] {
    const safe = Math.max(0, width)
    return rows.map(row => {
      const clipped = truncateToWidth(row, safe, '…')
      return this.palette.plain ? stripTerminalSequences(clipped) : clipped
    })
  }
}

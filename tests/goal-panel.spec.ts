import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { describe, expect, it } from 'vitest'
import { GoalPanel, goalPanelValue, type GoalPanelValue } from '../src/ui/goal-panel.js'
import { TodoPanel } from '../src/ui/todo-panel.js'
import { createPalette } from '../src/ui/theme.js'

const goal = (overrides: Partial<GoalPanelValue> = {}): GoalPanelValue => ({
  objective: 'Ship the migration',
  phase: 'active',
  roundsStarted: 1,
  maxGoalRounds: 256,
  activation: 'armed',
  ...overrides,
})

const plain = (rows: readonly string[]): string[] => rows.map(row => stripTerminalSequences(row))

describe('fixed goal strip', () => {
  it('hides absent, malformed and complete goals', () => {
    const strip = new GoalPanel(createPalette('plain'))
    expect(strip.render(100)).toEqual([])
    expect(strip.setGoal(undefined)).toBe(false)
    expect(strip.setGoal({ objective: 'no phase' })).toBe(false)
    expect(strip.setGoal(goal({ phase: 'complete' }))).toBe(true)
    expect(strip.render(100)).toEqual([])
    expect(strip.setGoal(goal({ phase: 'complete' }))).toBe(false)
  })

  it('shows the objective, phase and round count while idle', () => {
    const strip = new GoalPanel(createPalette('plain'))
    expect(strip.setGoal(goal())).toBe(true)
    expect(plain(strip.render(100))).toEqual(['• Goal active · 1/256 auto-continuation rounds', '  Ship the migration'])
  })

  it('distinguishes disarmed, paused and blocked goals', () => {
    const strip = new GoalPanel(createPalette('plain'))
    strip.setGoal(goal({ activation: 'disarmed' }))
    expect(plain(strip.render(100))[0]).toBe('• Goal active (disarmed) · 1/256 auto-continuation rounds')
    strip.setGoal(goal({ phase: 'paused' }))
    expect(plain(strip.render(100))[0]).toBe('• Goal paused · 1/256 auto-continuation rounds')
    strip.setGoal(goal({ phase: 'blocked', blockedReason: { code: 'needs-input', message: 'Waiting for the API key' } }))
    expect(plain(strip.render(100))).toEqual([
      '• Goal blocked · 1/256 auto-continuation rounds',
      '  Ship the migration',
      '  Waiting for the API key',
    ])
  })

  it('reports a change only when a displayed field differs', () => {
    const strip = new GoalPanel(createPalette('plain'))
    expect(strip.setGoal(goal())).toBe(true)
    expect(strip.setGoal(goal())).toBe(false)
    expect(strip.setGoal(goal({ roundsStarted: 2 }))).toBe(true)
    expect(strip.setGoal(goal({ activation: 'disarmed' }))).toBe(true)
    expect(strip.setGoal(undefined)).toBe(true)
    expect(strip.setGoal(undefined)).toBe(false)
  })

  it('colours the heading by state and keeps every row within the terminal width', () => {
    const palette = createPalette('dark')
    const strip = new GoalPanel(palette)
    strip.setGoal(goal({ phase: 'blocked', blockedReason: { message: 'blocked because of something long '.repeat(8) } }))
    const raw = strip.render(60).join('\n')
    expect(raw).toContain(palette.warning('Goal blocked'))
    expect(raw).toContain(palette.bold('Ship the migration'))
    for (const width of [1, 12, 32, 120]) {
      strip.setGoal(goal({ objective: 'A very long objective '.repeat(20) }))
      expect(strip.render(width).every(row => visibleWidth(row) <= width)).toBe(true)
    }
  })

  it('escapes control sequences in the objective and blocker text', () => {
    const unsafe = 'evil \x1b]52;c;Y2xpcA==\x07 first\nsecond'
    const strip = new GoalPanel(createPalette('plain'))
    strip.setGoal(goal({ phase: 'blocked', objective: unsafe, blockedReason: { message: unsafe } }))
    const raw = strip.render(100).join('\n')
    expect(raw).not.toContain('\x1b]52')
    expect(raw).toContain('\\x1b]52')
    expect(raw).toContain('first second')
  })

  it('stacks above the todo strip without sharing its turn-bound visibility', () => {
    const goalStrip = new GoalPanel(createPalette('plain'))
    const todoStrip = new TodoPanel(createPalette('plain'))
    goalStrip.setGoal(goal({ objective: 'Finish the release', roundsStarted: 3 }))
    todoStrip.setTodos([{ content: 'Run the tests', status: 'in_progress' }])
    todoStrip.setRunning(true)
    expect(plain([...goalStrip.render(100), ...todoStrip.render(100)])).toEqual([
      '• Goal active · 3/256 auto-continuation rounds',
      '  Finish the release',
      '• Todo 0/1 steps',
      '  ● Run the tests',
    ])
    // The turn ends: Todo goes away at once, the durable Goal stays.
    todoStrip.setRunning(false)
    expect(todoStrip.render(100)).toEqual([])
    expect(plain(goalStrip.render(100))).toEqual(['• Goal active · 3/256 auto-continuation rounds', '  Finish the release'])
    // Clearing the Goal leaves a live Todo unchanged.
    todoStrip.setRunning(true)
    goalStrip.setGoal(undefined)
    expect(goalStrip.render(100)).toEqual([])
    expect(plain(todoStrip.render(100))).toEqual(['• Todo 0/1 steps', '  ● Run the tests'])
  })

  it('normalizes the fields the Host goal view carries', () => {
    expect(goalPanelValue({ objective: 'x', phase: 'active', roundsStarted: 0, maxGoalRounds: 1, activation: 'armed' })).toEqual({
      objective: 'x', phase: 'active', roundsStarted: 0, maxGoalRounds: 1, activation: 'armed',
    })
    expect(goalPanelValue({ objective: 'x', phase: 'future', roundsStarted: 0, maxGoalRounds: 1 })).toBeUndefined()
    expect(goalPanelValue(null)).toBeUndefined()
  })
})

import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { describe, expect, it } from 'vitest'
import { ToolCard } from '../src/ui/tool-card.js'
import { todoEntries } from '../src/ui/todo-card.js'
import { createPalette, markdownTheme } from '../src/ui/theme.js'
import type { TranscriptBlock } from '../src/ui/transcript.js'

type Block = Extract<TranscriptBlock, { kind: 'tool' }>

/** The reference checklist: four settled tasks and the one still running. */
const list = [
  { content: 'Inspect runtime and config wiring', status: 'completed' },
  { content: 'Remove hardcoded step and call caps', status: 'completed' },
  { content: 'Wire optional runtime limits in config', status: 'completed' },
  { content: 'Update and add unit tests', status: 'completed' },
  { content: 'Run targeted cargo tests', status: 'in_progress' },
]

const tool = (overrides: Partial<Block> = {}): Block => ({
  kind: 'tool', callId: 'todo-1', name: 'todo_write', args: JSON.stringify({ todos: list }), pending: false,
  result: 'Updated todo list: 0 pending, 1 in progress, 4 completed.', ...overrides,
})
const argsFor = (todos: readonly unknown[]): string => JSON.stringify({ todos })

const render = (block: Block, width = 100, expanded = false, theme: 'plain' | 'dark' | 'light' = 'plain'): string[] => {
  const palette = createPalette(theme)
  const card = new ToolCard(block, { palette, markdown: markdownTheme(palette), showReasoning: true, maxEntries: 100 })
  card.setExpanded(expanded)
  return card.render(width)
}
const plain = (rows: readonly string[]): string => stripTerminalSequences(rows.join('\n'))
const rows = (block: Block, width = 100): string[] => render(block, width).map(row => stripTerminalSequences(row))

describe('todo checklist card', () => {
  it('renders the reference checklist under a progress heading without repeating the Host result', () => {
    const card = render(tool())
    expect(rows(tool())).toEqual([
      '• Todo write 4/5 steps',
      '  └ √ Inspect runtime and config wiring',
      '    √ Remove hardcoded step and call caps',
      '    √ Wire optional runtime limits in config',
      '    √ Update and add unit tests',
      '    ● Run targeted cargo tests',
    ])
    expect(plain(card)).not.toContain('Updated todo list')
  })

  it('moves the live state into the heading instead of a running body row', () => {
    const pending = plain(render(tool({ pending: true, result: undefined })))
    expect(pending).toContain('• Todo write 4/5 steps · loading…')
    expect(pending).not.toContain('running…')
    expect(plain(render(tool()))).not.toContain('loading…')
  })

  it('keeps the written order and marks completed, active and later tasks apart', () => {
    const block = tool({ args: argsFor([
      { content: 'First done', status: 'completed' },
      { content: 'Second active', status: 'in_progress' },
      { content: 'Third later', status: 'pending' },
    ]) })
    expect(rows(block)).toEqual([
      '• Todo write 1/3 steps',
      '  └ √ First done',
      '    ● Second active',
      '    ○ Third later',
    ])
  })

  it('reports a cleared list on one row', () => {
    const cleared = tool({ args: argsFor([]), result: 'Updated todo list: 0 pending, 0 in progress, 0 completed.' })
    expect(rows(cleared)).toEqual(['• Todo write 0 steps · cleared'])
    expect(plain(render(cleared))).not.toContain('Updated todo list')
  })

  it('colours markers and task text by state', () => {
    const palette = createPalette('dark')
    const block = tool({ args: argsFor([
      { content: 'First done', status: 'completed' },
      { content: 'Second active', status: 'in_progress' },
      { content: 'Third later', status: 'pending' },
    ]) })
    const card = new ToolCard(block, { palette, markdown: markdownTheme(palette), showReasoning: true, maxEntries: 100 })
    const raw = card.render(100).join('\n')
    expect(raw).toContain(palette.success('√ ') + palette.dim('First done'))
    expect(raw).toContain(palette.warning('● ') + palette.bold(palette.warning('Second active')))
    expect(raw).toContain(palette.dim('○ Third later'))
    expect(raw).toContain(palette.success('• '))
    const live = new ToolCard({ ...block, pending: true, result: undefined }, {
      palette, markdown: markdownTheme(palette), showReasoning: true, maxEntries: 100,
    })
    expect(live.render(100).join('\n')).toContain(palette.warning('• '))
  })

  it('renders every task by default without a fold row or a details footer', () => {
    const many = Array.from({ length: 12 }, (_, index) => ({ content: 'Task ' + index, status: index === 11 ? 'pending' : 'completed' }))
    const collapsed = rows(tool({ args: argsFor(many) }))
    expect(collapsed).toHaveLength(13)
    expect(collapsed[0]).toBe('• Todo write 11/12 steps')
    expect(collapsed.slice(1)).toEqual(many.map((task, index) => (index === 0 ? '  └ ' : '    ') + (index === 11 ? '○ ' : '√ ') + task.content))
    expect(collapsed.join('\n')).not.toContain('more steps')
    expect(collapsed.join('\n')).not.toContain('preview limit')
    expect(collapsed.join('\n')).not.toContain('Show details')
    expect(render(tool({ args: argsFor(many) }))).toEqual(render(tool({ args: argsFor(many) }), 100, true))
  })

  it('renders long lists past the old expanded cap with completed items kept in written order', () => {
    const many = Array.from({ length: 251 }, (_, index) => ({ content: 'Task ' + index, status: index % 3 === 0 ? 'completed' : index === 247 ? 'in_progress' : 'pending' }))
    const collapsed = rows(tool({ args: argsFor(many) }))
    expect(collapsed).toHaveLength(252)
    expect(collapsed[0]).toBe('• Todo write 84/251 steps')
    expect(collapsed[1]).toBe('  └ √ Task 0')
    expect(collapsed[2]).toBe('    ○ Task 1')
    expect(collapsed[248]).toBe('    ● Task 247')
    expect(collapsed[250]).toBe('    √ Task 249')
    expect(collapsed[251]).toBe('    ○ Task 250')
    expect(collapsed.join('\n')).not.toContain('more steps')
    expect(collapsed.join('\n')).not.toContain('preview limit')
    expect(plain(render(tool({ args: argsFor(many) }), 100, true))).toBe(collapsed.join('\n'))
  })

  it('does not shorten a task to a character cap before fitting it to the width', () => {
    const long = '步骤'.repeat(300) + 'END'
    const wide = rows(tool({ args: argsFor([{ content: long, status: 'pending' }]) }), 2000)
    expect(wide[1]).toBe('  └ ○ ' + long)
    expect(wide.join('\n')).not.toContain('…')
    expect(wide.join('\n')).not.toContain('more steps')
  })

  it('falls back to the generic argument preview for a snapshot it cannot trust', () => {
    expect(todoEntries('not json')).toBeUndefined()
    expect(todoEntries('{"todos":{}}')).toBeUndefined()
    expect(todoEntries(argsFor([{ content: 1, status: 'pending' }]))).toBeUndefined()
    expect(todoEntries(argsFor([{ content: 'x', status: 'blocked' }]))).toBeUndefined()
    expect(todoEntries(argsFor([{ content: '   ', status: 'pending' }]))).toBeUndefined()
    expect(todoEntries(argsFor([
      { content: 'same', status: 'pending' },
      { content: ' same ', status: 'completed' },
    ]))).toBeUndefined()
    expect(todoEntries(argsFor([{ content: 'x', status: 'pending', priority: 1 }]))).toBeUndefined()
    const text = plain(render(tool({ args: argsFor([{ content: 'x', status: 'blocked' }]) })))
    expect(text).toContain('todos=')
    expect(text).toContain('Updated todo list')
  })

  it('uses the Host-trimmed content and rejects lists the Host would reject', () => {
    expect(todoEntries(argsFor([{ content: '  first task  ', status: 'pending' }])))
      .toEqual([{ content: 'first task', status: 'pending' }])
    const blank = plain(render(tool({ args: argsFor([{ content: '  ', status: 'pending' }]) })))
    expect(blank).not.toContain('Todo write 0/1 steps')
    expect(blank).toContain('todos=')
  })

  it('keeps a failure reason and its status row beside the requested list', () => {
    const text = plain(render(tool({
      isError: true, errorCode: 'TOOL_ARGS_ERROR', errorName: 'ToolArgsError',
      result: 'todos[1].content duplicates "First done"',
    })))
    expect(text).toContain('• Todo write 4/5 steps')
    expect(text).toContain('todos[1].content duplicates')
    expect(text).toContain('└ error · ToolArgsError · TOOL_ARGS_ERROR')
    expect(text).toContain('Show details · ctrl+o')
    expect(plain(render(tool({ stopped: true, result: 'partial' })))).toContain('└ stopped')
    const reason = plain(render(tool({ isError: true, result: 'MODEL_RESULT', errorReason: 'USER_REASON' }), 100, true))
    expect(reason).toContain('MODEL_RESULT')
    expect(reason).toContain('USER_REASON')
  })

  it('keeps each task on one row and escapes control sequences', () => {
    const unsafe = 'evil \x1b]52;c;Y2xpcA==\x07 first\nsecond'
    const block = tool({ args: argsFor([{ content: unsafe, status: 'pending' }]) })
    const card = render(block)
    expect(card).toHaveLength(2)
    const text = plain(card)
    expect(text).toContain('first second')
    expect(text).not.toContain('\x1b]52')
    expect(text).toContain('\\x1b]52')
  })

  it.each([1, 12, 32, 120])('keeps every row inside %i columns', width => {
    const long = '步骤'.repeat(80)
    const card = render(tool({ args: argsFor([{ content: long, status: 'in_progress' }]) }), width)
    expect(card.every(row => visibleWidth(row) <= width)).toBe(true)
  })
})

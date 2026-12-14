/**
 * Todo-list card: one progress heading and a checklist row per task.
 *
 * @module dsh-native-tui/ui/todo-card
 */

import { Container, truncateToWidth, type Component } from '@earendil-works/pi-tui'
import type { Palette } from './theme.js'
import type { TranscriptBlock } from './transcript.js'
import { ToolBody, toolHeading, toolStateRow } from './transcript-chrome.js'
import { toolLabel, ToolOutput } from './tool-output.js'
import { highlightToolLabel, toolActionLabel } from './tool-label.js'

type ToolBlock = Extract<TranscriptBlock, { kind: 'tool' }>

/** Task lifecycle as the `todo_write` schema declares it. */
export type TodoStatus = 'pending' | 'in_progress' | 'completed'

/** One task the card can render. */
export interface TodoEntry {
  readonly content: string
  readonly status: TodoStatus
}

const TODO_STATUSES: ReadonlySet<string> = new Set<TodoStatus>(['pending', 'in_progress', 'completed'])

/** Checklist rows a collapsed card shows before folding the rest into one row. */
const COLLAPSED_STEPS = 10

/** Checklist rows an expanded card may paint, so a hostile list cannot stall a frame. */
const EXPANDED_STEPS = 200

/** Characters one task row keeps; the render width clips it further. */
const STEP_CHARS = 1000

/**
 * One fold row's count, pluralized for the card and the fixed strip.
 * @param count - steps the fold row stands for.
 * @returns the fold label without its leading ellipsis.
 */
export function moreSteps(count: number): string {
  return String(count) + ' more step' + (count === 1 ? '' : 's')
}

/**
 * Read one whole-list snapshot from parsed projection or argument data.
 *
 * A rejected call keeps its arguments verbatim, so every field here is model
 * input. Match the Host's deployment-independent checks: content is trimmed,
 * and blank or duplicate entries or unknown keys mean the snapshot was never
 * accepted.
 * @param value - `todos` value from tool arguments or the session projection.
 * @returns the list, or undefined when the value is not a todo snapshot.
 */
export function todoItems(value: unknown): readonly TodoEntry[] | undefined {
  if (!Array.isArray(value)) return undefined
  const entries: TodoEntry[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return undefined
    const record = item as Record<string, unknown>
    if (Object.keys(record).some(key => key !== 'content' && key !== 'status')) return undefined
    const { content: rawContent, status } = record
    if (typeof rawContent !== 'string' || typeof status !== 'string' || !TODO_STATUSES.has(status)) return undefined
    const content = rawContent.trim()
    if (content === '' || seen.has(content)) return undefined
    seen.add(content)
    entries.push({ content, status: status as TodoStatus })
  }
  return entries
}

/**
 * Read the whole-list snapshot from `todo_write` arguments.
 * @param raw - raw JSON arguments from the durable tool call.
 * @returns the list, or undefined when the arguments are not a todo snapshot.
 */
export function todoEntries(raw: string): readonly TodoEntry[] | undefined {
  let value: unknown
  try { value = JSON.parse(raw) }
  catch { return undefined }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  return todoItems((value as Record<string, unknown>).todos)
}

/** One checklist row: the marker keeps its semantic colour, the text follows the state. */
function stepRow(entry: TodoEntry, palette: Palette): string {
  const content = toolLabel(entry.content, STEP_CHARS)
  if (entry.status === 'completed') return palette.success('√ ') + palette.dim(content)
  if (entry.status === 'in_progress') return palette.warning('● ') + palette.bold(palette.warning(content))
  return palette.dim('○ ' + content)
}

/**
 * Checklist rows that never wrap: a wrapped task would move later markers out
 * of the glyph column and make the list read as prose.
 */
class Checklist implements Component {
  constructor(private readonly rows: readonly string[]) {}
  render(width: number): string[] {
    const safe = Math.max(0, width)
    return this.rows.map(row => truncateToWidth(row, safe, '…'))
  }
  invalidate(): void {}
}

/** A rendered todo card plus whether expansion reveals more. */
export interface TodoCardRender {
  readonly component: Component
  /** Whether the card withholds folded rows or a failure body until expansion. */
  readonly hidden: boolean
}

/**
 * Render the progress heading and checklist for one `todo_write` call.
 *
 * The Host result line repeats the counts this card derives from the same
 * list, so a successful call hides it; a failed or stopped call keeps its
 * reason next to the requested list.
 * @param block - tool call being rendered.
 * @param entries - parsed whole-list snapshot.
 * @param palette - active palette.
 * @param expanded - whether the card shows every retained row.
 * @returns the card and whether it withheld rows.
 */
export function renderTodoCard(block: ToolBlock, entries: readonly TodoEntry[], palette: Palette, expanded: boolean): TodoCardRender {
  const completed = entries.filter(entry => entry.status === 'completed').length
  const progress = entries.length === 0
    ? block.pending ? '0 steps' : '0 steps · cleared'
    : String(completed) + '/' + String(entries.length) + ' steps'
  const heading = highlightToolLabel(toolActionLabel(block), palette) + ' '
    + palette.dim(progress + (block.pending ? ' · loading…' : ''))
  const container = new Container()
  container.addChild(toolHeading(heading, palette, block))
  const body = new Container()
  const limit = expanded ? EXPANDED_STEPS : COLLAPSED_STEPS
  const rows = entries.slice(0, limit).map(entry => stepRow(entry, palette))
  const hidden = entries.length - rows.length
  if (hidden > 0) rows.push('  ' + palette.dim('… ' + moreSteps(hidden) + (expanded ? ' · preview limit' : '')))
  if (rows.length > 0) body.addChild(new Checklist(rows))
  let failureBody = false
  if (block.result?.trim() && (block.isError || block.stopped)) {
    body.addChild(new ToolOutput(block.result, palette, expanded, 10, 'start', block.isError))
    failureBody = true
  }
  const reason = block.errorReason?.trim() ?? ''
  if (block.isError && reason !== '' && reason !== (block.result ?? '').trim()) {
    body.addChild(new ToolOutput(block.errorReason ?? reason, palette, expanded, 5, 'start', true))
    failureBody = true
  }
  if (rows.length > 0 || body.children.length > 0) container.addChild(new ToolBody(body, palette))
  const state = toolStateRow(block, palette)
  if (state !== undefined) container.addChild(state)
  return { component: container, hidden: hidden > 0 || failureBody }
}

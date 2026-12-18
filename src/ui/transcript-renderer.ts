/**
 * The pi-tui component tree for one reduced transcript.
 *
 * The reducer in `transcript.ts` folds events into block data and the block
 * markup lives in `transcript-render.ts`. This module owns the part in
 * between: it keeps a block's component alive across rebuilds and places local
 * notices at their durable sequence.
 *
 * @module dsh-native-tui/ui/transcript-renderer
 */

import { Container, Spacer, type Component, type TuiMouseEvent, type TuiMouseEventResult } from '@earendil-works/pi-tui'
import type { DisplayMode } from '../config.js'
import { createTranscriptReducer, type TranscriptBlock, type TranscriptEntry, type TranscriptOptions } from './transcript.js'
import { AssistantMessage } from './assistant-message.js'
import { ToolCard } from './tool-card.js'
import { ContextMessage } from './context-message.js'
import { isCodeExecutionTool, renderTranscriptBlock } from './transcript-render.js'
import { EditGroupCard, groupEdits, type DisplayBlock } from './edit-group.js'
import { clearSourcePreviewCache } from './source-preview.js'
import { clearToolOutputCache } from './tool-output.js'
import { HIDDEN_TRANSCRIPT_NOTICE } from './transcript-window.js'

function renderDisplayBlock(block: DisplayBlock, options: TranscriptOptions): Component {
  return block.kind === 'edits' ? new EditGroupCard(block.tools, options) : renderTranscriptBlock(block, options)
}

/**
 * One transcript row component, memoized on the width it last painted at.
 *
 * pi-tui caches inside each leaf (parsed Markdown, padded Text) but always walks
 * the whole subtree: a Box re-renders its children before its own cache can
 * match. That walk is what makes a long transcript cost O(retained rows) per
 * paint — measured at 45 ms for 2000 rows — and it runs on the same event loop
 * that reads the model stream, so it also stretched the timestamps the decode
 * rate is measured from.
 *
 * The component itself is the memo key: {@link TranscriptRenderer.rebuild}
 * reuses the component exactly when its block value did not change, so a kept
 * component may keep its lines until the width moves. A rebuilt row gets a new
 * component and therefore a cold cache.
 */
class MemoBlock implements Component {
  private inner: Component
  private width = -1
  private lines: string[] | undefined
  /** Last click-chosen expansion; undefined follows the global Ctrl+O switch. */
  localOverride: boolean | undefined
  /** Reports a click-chosen state so the renderer can carry it across rebuilds. */
  onLocalOverride: ((expanded: boolean) => void) | undefined

  constructor(inner: Component) {
    this.inner = inner
  }

  render(width: number): string[] {
    const cached = this.lines
    if (cached !== undefined && this.width === width) return cached
    const lines = this.inner.render(width)
    this.width = width
    this.lines = lines
    return lines
  }

  update(block: DisplayBlock, options: TranscriptOptions): boolean {
    if (this.inner instanceof AssistantMessage && block.kind === 'assistant') this.inner.update(block)
    else if (this.inner instanceof ToolCard && block.kind === 'tool') this.inner.update(block)
    else if (this.inner instanceof EditGroupCard && block.kind === 'edits') this.inner.update(block.tools)
    else if ((this.inner instanceof ToolCard && block.kind === 'edits') || (this.inner instanceof EditGroupCard && block.kind === 'tool')) {
      this.inner = renderDisplayBlock(block, { ...options, toolsExpanded: this.inner.isExpanded })
    }
    else return false
    this.lines = undefined
    return true
  }

  setExpanded(expanded: boolean): void {
    if (!isExpandableInner(this.inner)) return
    this.inner.setExpanded(expanded)
    this.lines = undefined
  }

  /** Apply a global toggle unless this card already holds a local click state. */
  setGlobalExpanded(expanded: boolean): void {
    if (this.localOverride !== undefined) return
    this.setExpanded(expanded)
  }

  refreshPalette(block: DisplayBlock, options: TranscriptOptions): void {
    const expanded = this.localOverride ?? (isExpandableInner(this.inner) ? this.inner.isExpanded : options.toolsExpanded ?? false)
    this.inner = renderDisplayBlock(block, { ...options, toolsExpanded: expanded })
    this.lines = undefined
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const result = this.inner.handleMouse?.(event)
    if (result?.handled) {
      if (isExpandableInner(this.inner)) {
        this.localOverride = this.inner.isExpanded
        this.onLocalOverride?.(this.localOverride)
      }
      this.lines = undefined
    }
    return result
  }

  invalidate(): void {
    this.lines = undefined
    this.width = -1
    this.inner.invalidate?.()
  }
}

/** Components whose expansion is a user-toggleable card state. */
function isExpandableInner(inner: Component): inner is ToolCard | EditGroupCard | ContextMessage {
  return inner instanceof ToolCard || inner instanceof EditGroupCard || inner instanceof ContextMessage
}

/**
 * Whether a rebuilt block renders exactly what its predecessor rendered.
 * Blocks are pure data, so a field-wise comparison decides it without
 * touching the component tree. Arrays compare by length and element identity,
 * which fails safe: a false negative only rebuilds one component.
 * @param left - block from the previous rebuild.
 * @param right - block from the current rebuild.
 * @returns true when the previous component can be reused.
 */
export function sameTranscriptBlock(left: DisplayBlock, right: DisplayBlock): boolean {
  if (left === right) return true
  if (left.kind !== right.kind) return false
  const previous = right as unknown as Record<string, unknown>
  const keys = Object.keys(left)
  if (keys.length !== Object.keys(previous).length) return false
  for (const key of keys) {
    const before = (left as unknown as Record<string, unknown>)[key]
    const after = previous[key]
    if (before === after) continue
    if (key === 'content' && left.kind === 'assistant' && right.kind === 'assistant') {
      if (left.content?.length !== right.content?.length) return false
      if (left.content?.every((part, index) => part.type === right.content?.[index]?.type
        && part.text === right.content[index]?.text)) continue
      return false
    }
    if (key === 'tools' && left.kind === 'edits' && right.kind === 'edits') {
      if (left.tools.length !== right.tools.length) return false
      if (left.tools.every((tool, index) => sameTranscriptBlock(tool, right.tools[index]!))) continue
      return false
    }
    if (Array.isArray(before) && Array.isArray(after)) {
      if (before.length !== after.length) return false
      for (let index = 0; index < before.length; index += 1) if (before[index] !== after[index]) return false
      continue
    }
    return false
  }
  return true
}

/**
 * Whether a rebuild would paint exactly what the previous one painted.
 *
 * Frames are scheduled on a cadence, so some rebuilds land with no new event.
 * Comparing the block list keeps those from costing a terminal repaint; a false
 * negative only writes an identical screen.
 * @param left - blocks from the previous rebuild.
 * @param right - blocks from the current rebuild.
 * @returns true when the container would render the same rows.
 */
function sameTranscriptBlocks(left: readonly TranscriptBlock[], right: readonly TranscriptBlock[]): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (!sameTranscriptBlock(left[index]!, right[index]!)) return false
  }
  return true
}

/**
 * Stable identity of one reduced block, for carrying its component across a
 * rebuild. `maxEntries` drops old rows from the front and shifts every later
 * block's index, so index alignment cannot decide reuse. Live assistant rows
 * use the turn/step identity until their durable sequence is assigned.
 * @param block - one reduced block.
 * @returns a key stable for the block's lifetime, or undefined when it has none.
 */
function blockKey(block: DisplayBlock): string | undefined {
  switch (block.kind) {
    case 'edits': return 'tool:' + block.tools[0]!.callId
    case 'tool': return 'tool:' + block.callId
    case 'compaction': return 'compaction:' + block.compactionId
    case 'assistant': return block.live ? 'live:' + block.streamKey : block.seq === undefined ? undefined : 'assistant:' + String(block.seq)
    case 'user': return block.seq === undefined ? undefined : 'user:' + String(block.seq)
    case 'context': return block.seq === undefined ? undefined : 'context:' + String(block.seq)
    case 'notice': return block.seq === undefined ? undefined : 'notice:' + String(block.seq)
    case 'waiting': return undefined
  }
}

/** Pi-tui renderer for one reduced transcript. */
export class TranscriptRenderer {
  /** The row container: every reduced block, plus the separators between them. */
  readonly container = new Container()
  private entries: readonly TranscriptEntry[] = []
  private extra: readonly TranscriptBlock[] = []
  /** Component per stable block identity from the previous rebuild. */
  private cached = new Map<string, { readonly block: DisplayBlock; readonly component: Component }>()
  /** Click-chosen expansion per stable block identity, kept across rebuilds. */
  private readonly localOverrides = new Map<string, boolean>()
  /** Block list from the previous rebuild, for detecting a frame with nothing new. */
  private paintedBlocks: readonly TranscriptBlock[] | undefined
  /** Reducer version and notice references the painted blocks were built from. */
  private paintedReducerVersion = -1
  private paintedNotices: readonly TranscriptBlock[] = []
  private changed = false
  private cold = false
  private retained = 0
  private liveChars = 0
  private options: TranscriptOptions
  private reducer: ReturnType<typeof createTranscriptReducer>
  private reducedEntries: TranscriptEntry[] = []
  private liveStart: number | undefined
  private entryWindow: readonly TranscriptEntry[] | undefined
  /** Whether a previous batched trim hid rows, so the notice survives an entries slice. */
  private historyHidden = false
  /**
   * Spacing is stateless, so one instance serves every block. Reusing it
   * keeps a saturated rebuild from allocating thousands of components per
   * frame, which is what showed up as GC hitches in the stream probe.
   */
  private readonly gap = new Spacer(1)

  /**
   * Index into the last reduced event window below which no retained block
   * needs anything. A caller may drop that prefix before the next rebuild.
   */
  get retainedFrom(): number {
    return this.retained
  }

  /** Characters in the trailing live assistant block; its re-render dominates a stream frame. */
  get liveContentLength(): number {
    return this.liveChars
  }

  /** True when the last rebuild changed what the container would paint. */
  get contentChanged(): boolean {
    return this.changed
  }

  /**
   * True when the last rebuild had no previous rows to compare against.
   *
   * Such a frame re-creates every component, so its cost is a one-off startup
   * or mode-change spike; the stream pacer must not treat it as a steady cost.
   */
  get coldRebuild(): boolean {
    return this.cold
  }

  /**
   * @param options - reduction and styling options.
   */
  constructor(options: TranscriptOptions) {
    this.options = {
      ...options,
      toolMemory: options.toolMemory ?? {
        settled: new Set(),
        pruned: new Set(),
        prunedSeqs: new Set(),
        callBySeq: new Map(),
        knownCalls: new Set(),
      },
    }
    this.reducer = createTranscriptReducer(this.options)
  }

  /** Switch reasoning/code-execution density and rebuild the existing event window. */
  setDisplayModes(thinkingDisplay: DisplayMode, runCodeDisplay: DisplayMode): void {
    if (this.options.thinkingDisplay === thinkingDisplay && this.options.runCodeDisplay === runCodeDisplay) return
    this.options = { ...this.options, thinkingDisplay, runCodeDisplay }
    // Density is a render option rather than part of TranscriptBlock, so the
    // rows it changes must be rebuilt. Everything else keeps its component: a
    // long session would otherwise re-render its whole transcript on one setting
    // change, stalling the loop that also reads the model stream.
    for (const [key, cached] of this.cached) {
      if (cached.block.kind === 'assistant'
        || (cached.block.kind === 'tool' && isCodeExecutionTool(cached.block.name))) {
        this.cached.delete(key)
      }
    }
    this.paintedBlocks = undefined
    this.resetReduction()
    this.rebuild()
  }

  /** Toggle tool and context previews while preserving component identity. */
  toggleToolPreviews(): void {
    this.options = { ...this.options, toolsExpanded: !this.options.toolsExpanded }
    for (const cached of this.cached.values()) {
      if ((cached.block.kind === 'tool' || cached.block.kind === 'edits' || cached.block.kind === 'context') && cached.component instanceof MemoBlock) cached.component.setGlobalExpanded(this.options.toolsExpanded ?? false)
    }
    this.paintedBlocks = undefined
    this.rebuild()
  }

  /** Recreate styled leaves after terminal colors change, preserving local expansion. */
  refreshPalette(): void {
    clearSourcePreviewCache()
    clearToolOutputCache()
    for (const cached of this.cached.values()) {
      if (cached.component instanceof MemoBlock) cached.component.refreshPalette(cached.block, this.options)
    }
    this.paintedBlocks = undefined
    this.rebuild()
  }

  /** Change the retained transcript row budget and rebuild. */
  setMaxEntries(maxEntries: number): boolean {
    if (this.options.maxEntries === maxEntries) return false
    this.options = { ...this.options, maxEntries }
    this.resetReduction()
    this.rebuild()
    return true
  }

  /**
   * Replace both the event window and local notices in one rebuild.
   * @param entries - contiguous durable and transient event window.
   * @param notices - local notices placed by durable sequence.
   */
  set(entries: readonly TranscriptEntry[], notices: readonly TranscriptBlock[], cwd = this.options.cwd): void {
    if (cwd !== this.options.cwd) {
      this.options = { ...this.options, cwd }
      for (const cached of this.cached.values()) {
        if ((cached.block.kind === 'tool' || cached.block.kind === 'edits') && cached.component instanceof MemoBlock) cached.component.refreshPalette(cached.block, this.options)
      }
      this.paintedBlocks = undefined
    }
    this.entries = entries
    this.extra = notices
    this.rebuild()
  }

  /** Replace the event window and rebuilt rows. */
  setEntries(entries: readonly TranscriptEntry[]): void {
    this.entries = entries
    this.rebuild()
  }

  /** Add local-only notices after the durable transcript. */
  setNotices(notices: readonly TranscriptBlock[]): void {
    this.extra = notices
    this.rebuild()
  }

  /** Remove every rendered row, including local notices. */
  clear(): void {
    this.entries = []
    this.extra = []
    clearSourcePreviewCache()
    clearToolOutputCache()
    this.options.toolMemory?.settled.clear()
    this.options.toolMemory?.pruned.clear()
    this.options.toolMemory?.prunedSeqs.clear()
    this.options.toolMemory?.callBySeq.clear()
    this.options.toolMemory?.knownCalls.clear()
    this.cached.clear()
    this.localOverrides.clear()
    this.historyHidden = false
    this.resetReduction()
    this.paintedBlocks = undefined
    this.changed = false
    this.container.clear()
  }

  private resetReduction(): void {
    this.reducer = createTranscriptReducer(this.options)
    this.reducedEntries = []
    this.liveStart = undefined
    this.entryWindow = undefined
    this.paintedReducerVersion = -1
  }

  /** Whether the local notices are the very same block objects as the painted ones. */
  private sameNotices(): boolean {
    if (this.paintedNotices.length !== this.extra.length) return false
    for (let index = 0; index < this.extra.length; index += 1) {
      if (this.paintedNotices[index] !== this.extra[index]) return false
    }
    return true
  }

  private canSettleLiveTail(): boolean {
    const start = this.liveStart
    if (start === undefined || this.entries.length < start) return false
    for (let index = 0; index < start; index += 1) {
      if (this.reducedEntries[index] !== this.entries[index]) return false
    }
    let stepKey: string | undefined
    for (let index = start; index < this.reducedEntries.length; index += 1) {
      const entry = this.reducedEntries[index]!
      if (entry.type !== 'live') return false
      const key = `${entry.event.data.turn}:${entry.event.data.step}`
      if (stepKey === undefined) stepKey = key
      else if (stepKey !== key) return false
    }
    if (stepKey === undefined) return false
    for (let index = start; index < this.entries.length; index += 1) {
      const entry = this.entries[index]!
      if (entry.type !== 'event') continue
      const event = entry.event
      if ((event.type === 'assistant/message' || event.type === 'assistant/attempt')
        && `${event.data.turn}:${event.data.step}` === stepKey) return true
    }
    return false
  }

  private rebuild(): void {
    // Hot path for frames with no new entries or notices: no reduce, no full
    // block comparison, no allocation. All option/mode changes invalidate
    // paintedBlocks first, so a skip can only mean the window really is unchanged.
    if (this.paintedBlocks !== undefined
      && this.entryWindow === this.entries
      && this.reducedEntries.length === this.entries.length
      && (this.entries.length === 0 || (this.reducedEntries[0] === this.entries[0]
        && this.reducedEntries.at(-1) === this.entries[this.reducedEntries.length - 1]))
      && this.sameNotices()) {
      this.changed = false
      this.cold = false
      return
    }
    const sameWindow = this.entryWindow === this.entries
      && this.reducedEntries[0] === this.entries[0]
      && this.reducedEntries.at(-1) === this.entries[this.reducedEntries.length - 1]
    const prefixValid = this.reducedEntries.length <= this.entries.length
      && (sameWindow || this.reducedEntries.every((entry, index) => entry === this.entries[index]))
    if (!prefixValid) {
      if (this.canSettleLiveTail()) {
        this.reducedEntries.length = this.liveStart!
        this.liveStart = undefined
      } else {
        this.resetReduction()
      }
    }
    this.entryWindow = this.entries
    const offset = this.reducedEntries.length
    this.reducer.append(this.entries, offset)
    for (let index = offset; index < this.entries.length; index += 1) {
      const entry = this.entries[index]!
      if (entry.type === 'live' && this.liveStart === undefined) this.liveStart = this.reducedEntries.length
      this.reducedEntries.push(entry)
    }
    const reduction = this.reducer.reduce()
    this.retained = reduction.retainedFrom
    const durable = reduction.blocks
    const anchored = this.extra.filter((notice): notice is TranscriptBlock & { afterSeq: number } => notice.afterSeq !== undefined)
    const trailing = this.extra.filter(notice => notice.afterSeq === undefined)
    const blocks: TranscriptBlock[] = []
    const pending = [...anchored]
    for (const block of durable) {
      const positionSeq = block.kind === 'tool' ? block.positionSeq ?? block.seq : block.seq
      // A synthetic history marker has no chronological position of its own.
      while (pending.length > 0 && !(block.kind === 'notice' && positionSeq === undefined)) {
        const notice = pending[0]!
        // An assistant row keeps its stream key after settlement, so a notice
        // raised while it was live stays under it. The plain seq test would
        // lift the notice above the row before (and after) that settlement.
        if (notice.afterStreamKey !== undefined && block.kind === 'assistant'
          && block.streamKey === notice.afterStreamKey) break
        if (notice.afterSeq >= (positionSeq ?? Number.POSITIVE_INFINITY)) break
        blocks.push(pending.shift()!)
      }
      blocks.push(block)
    }
    blocks.push(...pending, ...trailing)
    const hasHiddenNotice = blocks.some(block => block.kind === 'notice' && block.text === HIDDEN_TRANSCRIPT_NOTICE)
    if (hasHiddenNotice) this.historyHidden = true
    else if (this.historyHidden) {
      blocks.unshift({ kind: 'notice', tone: 'info', text: HIDDEN_TRANSCRIPT_NOTICE })
    }
    const previous = this.paintedBlocks
    const cold = previous === undefined
    const reducerUnchanged = previous !== undefined
      && this.reducer.version === this.paintedReducerVersion
      && this.sameNotices()
    this.changed = previous === undefined
      || !(reducerUnchanged || sameTranscriptBlocks(previous, blocks))
    this.cold = cold && this.changed
    if (!this.changed) {
      this.paintedReducerVersion = this.reducer.version
      this.paintedNotices = this.extra.slice()
      return
    }
    this.paintedBlocks = blocks
    this.paintedReducerVersion = this.reducer.version
    this.paintedNotices = this.extra.slice()
    const next = new Map<string, { readonly block: DisplayBlock; readonly component: Component }>()
    let liveChars = 0
    this.container.clear()
    for (const [index, block] of groupEdits(blocks).entries()) {
      if (block.kind === 'assistant' && block.live) liveChars += block.text.length + (block.reasoning?.length ?? 0)
      if (index > 0) this.container.addChild(this.gap)
      const key = blockKey(block)
      const previous = key === undefined ? undefined : this.cached.get(key)
      // Identity survives window shifts; assistant updates retain completed leaves.
      const component = previous !== undefined && (sameTranscriptBlock(previous.block, block)
        || previous.component instanceof MemoBlock && previous.component.update(block, this.options))
        ? previous.component
        : this.createMemoBlock(block, key)
      if (key !== undefined) next.set(key, { block, component })
      this.container.addChild(component)
    }
    this.cached = next
    for (const key of this.localOverrides.keys()) if (!next.has(key)) this.localOverrides.delete(key)
    this.liveChars = liveChars
  }

  /** Build one memo row, carrying a click-chosen expansion across component recreation. */
  private createMemoBlock(block: DisplayBlock, key: string | undefined): MemoBlock {
    const override = key === undefined ? undefined : this.localOverrides.get(key)
    const expanded = override ?? this.options.toolsExpanded ?? false
    const memo = new MemoBlock(renderDisplayBlock(block, { ...this.options, toolsExpanded: expanded }))
    if (override !== undefined) memo.localOverride = override
    if (key !== undefined) memo.onLocalOverride = value => { this.localOverrides.set(key, value) }
    return memo
  }
}

/**
 * Markdown body that re-renders only its streaming tail.
 *
 * pi-tui's `Markdown` caches on the exact text, so a live assistant message
 * re-parses and re-wraps its whole body on every frame: 50 KB measured ~4.8 ms.
 * Markdown blocks are parsed and wrapped independently, so a completed block
 * renders identically whether it sits at the front of a document or in a
 * component of its own. This component keeps the completed prefix in frozen
 * components and hands only the trailing block to a live one.
 *
 * The split always lands on a blank line outside a fenced code block, and never
 * before an indented line, so list items, quotes and indented continuations are
 * not cut in half. It is abandoned for the rest of the document once a link
 * reference definition appears: those resolve against the whole document, so a
 * definition in one half would be invisible to the other.
 *
 * @module dsh-native-tui/ui/stream-markdown
 */

import { Markdown, type Component, type MarkdownTheme } from '@earendil-works/pi-tui'

/**
 * Shortest body that is worth splitting.
 *
 * Below this the single component is already cheap, and rendering exactly as
 * before keeps short rows free of any split-related difference.
 */
const SPLIT_MIN_CHARS = 4096

/** Frozen chunks grow until this size, so a long message keeps few components. */
const FROZEN_MERGE_CHARS = 8192

/**
 * Largest live tail re-parsed on one append.
 *
 * Reaching this size freezes completed source lines into immutable chunks so
 * the next frame only renders a bounded remainder.
 */
const LIVE_TAIL_LIMIT = 4096

/**
 * A link reference definition (`[label]: url`) or footnote definition
 * (`[^note]: …`), indented by at most three spaces.
 *
 * These resolve against the entire document, so a split would hide every
 * definition from the half that does not contain it.
 */
const REFERENCE_DEFINITION = /^ {0,3}\[[^\]]+\]:/u

interface FrozenChunk {
  text: string
  readonly component: Markdown
  /** Drop the leading border line of a continued fenced code block. */
  readonly trimFirst?: boolean
  /** Drop the synthetic closing fence line of a chunk frozen inside an open fence. */
  readonly trimLast?: boolean
  /** The following chunk continues the same block, so no blank separator is inserted. */
  readonly continues?: boolean
}

/** Opening state of a fenced code block so nested or mixed fences stay intact. */
interface FenceState {
  readonly char: '`' | '~'
  readonly length: number
}

/** One markdown block boundary this component has found. */
interface ScanState {
  /** Offset after the last complete source line that was inspected. */
  scanned: number
  fence: FenceState | undefined
  /** Offset after a blank line that a following block may start at. */
  pendingBlank: number | undefined
  /** Offset the frozen prefix currently ends at. */
  split: number
  /** Set once the document defines a link reference; splitting stops for good. */
  definesReference: boolean
  /** Raw opening line of a top-level fence, preserved for continuation chunks. */
  fenceOpening: string | undefined
  /** Whether the open fence can be split at line boundaries. */
  fenceFreezable: boolean
}

/**
 * One markdown document whose completed prefix is rendered once.
 *
 * The output matches `new Markdown(text, 0, 0, theme).render(width)` line for
 * line: blocks are independent, one blank line separates the frozen components
 * from the live one exactly as it separates blocks inside a single component,
 * and a document that defines link references is rendered whole.
 */
export class StreamMarkdown implements Component {
  private text: string
  private liveText = ''
  private readonly live: Markdown
  private readonly frozen: FrozenChunk[] = []
  /** Source length of the frozen prefix; each chunk stores only its own text. */
  private frozenLength = 0
  /** Render the document as one component: it defines link references. */
  private whole = false
  private scan: ScanState = { scanned: 0, fence: undefined, pendingBlank: undefined, split: 0, definesReference: false, fenceOpening: undefined, fenceFreezable: false }
  /** Synthetic fence opener prepended to live text after freezing inside an open fence. */
  private livePrefix = ''
  private width = -1
  private lines: string[] | undefined

  /**
   * @param text - initial markdown source.
   * @param theme - markdown theme shared with the frozen components.
   */
  constructor(text: string, private readonly theme: MarkdownTheme) {
    this.text = text
    this.live = new Markdown(text, 0, 0, theme)
    this.liveText = text
    this.sync()
  }

  /**
   * Replace the source. An append keeps the frozen prefix and the scan position.
   * @param text - the complete new source, not a delta.
   */
  setText(text: string): void {
    if (text === this.text) return
    if (!text.startsWith(this.text)) this.reset()
    this.text = text
    this.sync()
    this.lines = undefined
  }

  render(width: number): string[] {
    if (this.lines !== undefined && this.width === width) return this.lines
    this.width = width
    const lines: string[] = []
    for (const chunk of this.frozen) {
      const rendered = chunk.component.render(width)
      const start = chunk.trimFirst ? 1 : 0
      const end = chunk.trimLast ? Math.max(start, rendered.length - 1) : rendered.length
      for (let index = start; index < end; index += 1) lines.push(rendered[index]!)
    }
    const live = this.live.render(width)
    const liveStart = this.livePrefix === '' ? 0 : 1
    const lastFrozen = this.frozen.at(-1)
    // One blank line separates adjacent blocks. A frozen chunk whose source ended
    // with a blank line already renders that separator, so only add a missing one.
    if (live.length > liveStart && lines.length > 0 && !(lastFrozen?.continues ?? false)
      && this.livePrefix === '' && (lines.at(-1) ?? '').trim() !== '') {
      lines.push(' '.repeat(Math.max(0, width)))
    }
    for (let index = liveStart; index < live.length; index += 1) lines.push(live[index]!)
    this.lines = lines
    return lines
  }

  invalidate(): void {
    this.lines = undefined
    for (const chunk of this.frozen) chunk.component.invalidate()
    this.live.invalidate()
  }

  /**
   * Drop every cached component and start the scan over.
   *
   * Only a replaced source needs this; an append keeps both. The caller must
   * re-run {@link sync}, which rescans the whole document once.
   */
  private reset(): void {
    this.frozen.length = 0
    this.frozenLength = 0
    this.whole = false
    this.livePrefix = ''
    this.scan = { scanned: 0, fence: undefined, pendingBlank: undefined, split: 0, definesReference: false, fenceOpening: undefined, fenceFreezable: false }
  }

  /** Extend the block scan, then move text between the frozen prefix and the live tail. */
  private sync(): void {
    this.scanBlocks()
    const trailingReference = this.scan.fence === undefined && this.trailingReference()
    if (this.scan.definesReference || trailingReference) this.whole = true
    if (this.whole) {
      this.dropFrozen()
      // The live component owns the whole document, definitions included.
      if (this.text !== this.liveText) {
        this.liveText = this.text
        this.live.setText(this.text)
      }
      return
    }
    if (this.text.length >= SPLIT_MIN_CHARS) {
      if (this.scan.split > this.frozenLength) this.freezeTo(this.scan.split)
      if (this.scan.fence !== undefined) this.freezeOpenFence()
      else this.freezeLongLiveBlock()
    }
    const live = this.livePrefix + this.text.slice(this.frozenLength)
    if (live !== this.liveText) {
      this.liveText = live
      this.live.setText(live)
    }
  }

  /** Forget the frozen prefix without disturbing the scan. */
  private dropFrozen(): void {
    this.frozen.length = 0
    this.frozenLength = 0
    this.livePrefix = ''
  }

  /** Whether the partial line after the scanned prefix defines a link reference. */
  private trailingReference(): boolean {
    const start = this.scan.scanned
    if (start >= this.text.length) return false
    const newline = this.text.indexOf('\n', start)
    const end = newline === -1 ? this.text.length : newline
    // A definition lives in one line; offer enough of the line for the label.
    return REFERENCE_DEFINITION.test(this.text.slice(start, Math.min(end, start + 512)))
  }

  /** Add one frozen chunk, merging only plain adjacent block chunks. */
  private freezeChunk(text: string, flags: Pick<FrozenChunk, 'trimFirst' | 'trimLast' | 'continues'> = {}): void {
    const last = this.frozen.at(-1)
    if (!flags.trimFirst && !flags.trimLast && !flags.continues
      && last !== undefined && !last.trimFirst && !last.trimLast && !last.continues
      && last.text.length + text.length <= FROZEN_MERGE_CHARS) {
      last.text += text
      last.component.setText(last.text)
      return
    }
    this.frozen.push({ text, component: new Markdown(text, 0, 0, this.theme), ...flags })
  }

  /** Freeze the source prefix up to a complete block boundary. */
  private freezeTo(end: number): void {
    if (end <= this.frozenLength) return
    const prefix = this.livePrefix
    const source = prefix + this.text.slice(this.frozenLength, end)
    this.freezeChunk(source, prefix === '' ? {} : { trimFirst: true })
    this.frozenLength = end
    this.livePrefix = ''
  }

  /**
   * Freeze complete lines of an open top-level fence.
   *
   * The frozen chunk gets a synthetic closing fence whose last border line is
   * dropped at render time; the live remainder is parsed with the original
   * opening line prepended and its synthetic opening border dropped, so the
   * visible code block stays one continuous block while streaming.
   */
  private freezeOpenFence(): void {
    const fence = this.scan.fence
    const opening = this.scan.fenceOpening
    if (fence === undefined || opening === undefined || !this.scan.fenceFreezable) return
    // Keep at least the newest line in the live component: a synthetic fence
    // with no body renders an extra blank code line before its border.
    let end = this.text.lastIndexOf('\n') + 1
    if (end === this.text.length) end = this.text.lastIndexOf('\n', end - 2) + 1
    if (end <= this.frozenLength) return
    const prefix = this.livePrefix
    const source = prefix + this.text.slice(this.frozenLength, end)
      + fence.char.repeat(fence.length)
    this.freezeChunk(source, { ...(prefix === '' ? {} : { trimFirst: true }), trimLast: true, continues: true })
    this.frozenLength = end
    this.livePrefix = opening + '\n'
  }

  /** Freeze a bounded prefix of a long block that never reaches a blank line. */
  private freezeLongLiveBlock(): void {
    const length = this.text.length - this.frozenLength
    if (length <= LIVE_TAIL_LIMIT) return
    const minimum = this.text.length - LIVE_TAIL_LIMIT
    let cut = this.text.lastIndexOf('\n') + 1
    if (cut <= minimum || cut <= this.frozenLength) {
      cut = -1
      for (let index = this.text.length - 1; index > minimum && index > this.frozenLength; index -= 1) {
        const code = this.text.charCodeAt(index)
        if (code === 0x20 || code === 0x09 || code === 0x0a) { cut = index + 1; break }
      }
    }
    if (cut <= 0) cut = this.text.length
    if (cut > this.frozenLength && cut < this.text.length && cut > 0) {
      const previous = this.text.charCodeAt(cut - 1)
      if (previous >= 0xd800 && previous <= 0xdbff) cut -= 1
    }
    if (cut <= this.frozenLength) return
    const prefix = this.livePrefix
    const source = prefix + this.text.slice(this.frozenLength, cut)
    this.freezeChunk(source, { ...(prefix === '' ? {} : { trimFirst: true }), continues: true })
    this.frozenLength = cut
    this.livePrefix = ''
  }

  /**
   * Inspect the source lines that appended since the last call.
   *
   * A fence toggles on a fence line, a blank line outside a fence is a block
   * boundary, and the offset is only remembered once the next line is
   * unindented — an indented line continues the block above it. A reference
   * definition disables splitting for the rest of the document.
   */
  private scanBlocks(): void {
    const complete = this.text.lastIndexOf('\n') + 1
    let index = this.scan.scanned
    while (index < complete) {
      const end = this.text.indexOf('\n', index) + 1
      const line = this.text.slice(index, Math.max(index, end - 1))
      const trimmed = line.trimStart()
      let spaces = 0
      while (spaces < line.length && line[spaces] === ' ') spaces += 1
      if (this.scan.fence === undefined && REFERENCE_DEFINITION.test(line)) this.scan.definesReference = true
      if (this.scan.fence !== undefined) {
        if (spaces <= 3) {
          const closeMatch = /^(`{3,}|~{3,})[ \t]*$/u.exec(line.slice(spaces))
          if (closeMatch !== null && closeMatch[1]![0] === this.scan.fence.char && closeMatch[1]!.length >= this.scan.fence.length) {
            this.scan.fence = undefined
            this.scan.fenceOpening = undefined
            this.scan.fenceFreezable = false
          }
        }
        this.scan.pendingBlank = undefined
      }
      else {
        const openMatch = spaces <= 3 ? /^(`{3,}|~{3,})(.*)$/u.exec(line.slice(spaces)) : null
        const validBacktick = openMatch !== null && (openMatch[1]![0] !== '`' || !openMatch[2]!.includes('`'))
        if (openMatch !== null && validBacktick) {
          this.scan.fence = { char: openMatch[1]![0] as '`' | '~', length: openMatch[1]!.length }
          if (spaces === 0) {
            this.scan.fenceOpening = line
            this.scan.fenceFreezable = true
          }
          else {
            this.scan.fenceOpening = undefined
            this.scan.fenceFreezable = false
          }
          this.scan.pendingBlank = undefined
        }
        else if (trimmed === '') {
          this.scan.pendingBlank = end
        }
        else if (this.scan.pendingBlank !== undefined) {
          const pending = this.scan.pendingBlank
          this.scan.pendingBlank = undefined
          if (line[0] !== ' ' && line[0] !== '\t') this.scan.split = pending
        }
      }
      index = end
    }
    this.scan.scanned = complete
  }
}

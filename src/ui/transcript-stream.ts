import type { ContentBlock, StreamChunk } from '@deepseek-ai/dsh-llm/types'
import type { TranscriptBlock, TranscriptOptions } from './transcript.js'

export interface AssistantPart {
  readonly type: 'text' | 'reasoning'
  readonly text: string
}

interface StreamPart {
  readonly type: 'text' | 'reasoning'
  readonly index: number
  /** Received pieces in arrival order; joined lazily into {@link text}. */
  readonly chunks: string[]
  /** UTF-16 length of all chunks, kept for block-end replacement checks. */
  length: number
  /** Cached join, cleared when a chunk arrives. */
  text: string | undefined
}

/** Join a part's queued chunks once per dirty projection. */
function partText(part: StreamPart): string {
  if (part.text === undefined) {
    part.text = part.chunks.length === 0 ? '' : part.chunks.length === 1 ? part.chunks[0]! : part.chunks.join('')
  }
  return part.text
}

/** Replace a part's content with one complete block. */
function replacePartText(part: StreamPart, text: string): void {
  part.chunks.length = 0
  part.chunks.push(text)
  part.length = text.length
  part.text = text
}

/** Accumulates received content in provider order without a local playback queue. */
export class AssistantStream {
  private parts: StreamPart[] = []
  private live = true
  private seq: number | undefined
  private dirty = true
  private projected: TranscriptBlock | undefined

  constructor(
    readonly key: string,
    private readonly options: TranscriptOptions,
    /** Row identity kept when an attempt replaces this stream. */
    private readonly rowKey: string = key,
  ) {}

  append(chunk: StreamChunk): void {
    if (chunk.type === 'block-start') {
      if (chunk.blockType !== 'reasoning' && chunk.blockType !== 'text') return
      this.dirty = true
      if (!this.parts.some(part => part.index === chunk.index)) {
        this.parts.push({ type: chunk.blockType, index: chunk.index, chunks: [], length: 0, text: '' })
        this.parts.sort((left, right) => left.index - right.index)
      }
      return
    }
    if (chunk.type !== 'text-delta' && chunk.type !== 'reasoning-delta' && chunk.type !== 'block-end') return
    const type = chunk.type === 'block-end' ? chunk.block.type : chunk.type === 'text-delta' ? 'text' : 'reasoning'
    if (type !== 'text' && type !== 'reasoning') return
    this.dirty = true
    const text = chunk.type === 'block-end' && (chunk.block.type === 'text' || chunk.block.type === 'reasoning')
      ? chunk.block.text : 'text' in chunk ? chunk.text : ''
    const index = chunk.index ?? this.parts.at(-1)?.index ?? 0
    const position = this.parts.findIndex(part => part.index === index && part.type === type)
    const previous = this.parts[position]
    if (chunk.type === 'block-end') {
      if (previous === undefined) {
        const part: StreamPart = { type, index, chunks: [text], length: text.length, text }
        this.parts.push(part)
        this.parts.sort((left, right) => left.index - right.index)
      }
      else if (text.length >= previous.length) {
        replacePartText(previous, text)
      }
      return
    }
    if (text === '') return
    if (previous === undefined) {
      const part: StreamPart = { type, index, chunks: [text], length: text.length, text }
      this.parts.push(part)
      this.parts.sort((left, right) => left.index - right.index)
    }
    else {
      previous.chunks.push(text)
      previous.length += text.length
      previous.text = undefined
    }
  }

  settle(content: readonly ContentBlock[], seq: number): void {
    this.live = false
    this.dirty = true
    this.seq = seq
    this.parts = content.flatMap((block, index): StreamPart[] => {
      if (block.type === 'tool-call' || block.type === 'tool-addition' || block.type === 'tool-removal') return []
      const type = block.type === 'reasoning' ? 'reasoning' : 'text'
      const text = block.type === 'text' || block.type === 'reasoning' ? block.text
        : block.type === 'image' ? '[image ' + (block.attachment.name ?? block.attachment.mediaType) + ']'
          : block.type === 'file' ? '[file ' + block.attachment.name + ']' : '[content]'
      return [{ type, index, chunks: [text], length: text.length, text }]
    })
  }

  project(): TranscriptBlock {
    if (!this.dirty && this.projected !== undefined) return this.projected
    this.dirty = false
    const mode = this.options.thinkingDisplay ?? (this.options.showReasoning ? 'detailed' : 'hidden')
    const content: AssistantPart[] = []
    const texts: string[] = []
    const reasonings: string[] = []
    for (const part of this.parts) {
      if (part.length === 0 || part.type === 'reasoning' && mode === 'hidden') continue
      const text = partText(part)
      if (text === '') continue
      content.push({ type: part.type, text })
      if (part.type === 'text') texts.push(text)
      else reasonings.push(text)
    }
    const block: TranscriptBlock = {
      kind: 'assistant',
      text: texts.length === 1 ? texts[0]! : texts.join(''),
      ...(reasonings.length === 0 ? {} : { reasoning: reasonings.length === 1 ? reasonings[0]! : reasonings.join('') }),
      content,
      live: this.live,
      // Kept after settlement so a notice raised mid-stream can stay under this
      // row instead of jumping above it once the durable message assigns a seq.
      streamKey: this.rowKey,
      ...(this.seq === undefined ? {} : { seq: this.seq }),
    }
    this.projected = block
    return block
  }
}

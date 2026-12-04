import { stripTerminalSequences, truncateToWidth, visibleWidth, type Component } from '@earendil-works/pi-tui'

function truncate(text: string, width: number): string {
  const result = truncateToWidth(text, width, '…')
  return text.includes('\u001B') ? result : stripTerminalSequences(result)
}

/** One status field; larger priorities are hidden first when space runs out. */
export interface StatusSegment {
  readonly text: string
  readonly compact?: string
  readonly priority?: number
  /** Which line of a multi-line row this field belongs to; defaults to the first. */
  readonly row?: number
}

export interface StatusBarTarget {
  setSegments(segments: readonly StatusSegment[]): void
}

/** Layout a status row keeps for the lifetime of the terminal. */
export interface StatusBarOptions {
  /**
   * Lines the row occupies.
   *
   * A configured line always renders, even when no field names it: the block
   * sits above the prompt in a fixed-height layout, and a row that appeared or
   * vanished between repaints would shift everything drawn above it.
   */
  readonly lines?: number
  /** Center each line in the terminal width instead of starting at column 0. */
  readonly align?: 'left' | 'center'
}

/** A fixed-height status row that reflows its fields on every terminal resize. */
export class StatusBar implements Component, StatusBarTarget {
  private segments: readonly StatusSegment[] = []
  private lastWidth = -1
  private lastSep: string | undefined
  private cachedLines: string[] | undefined
  private readonly lines: number
  private readonly align: 'left' | 'center'

  constructor(
    private readonly separator: string | (() => string),
    options: StatusBarOptions = {},
  ) {
    this.lines = Math.max(1, Math.trunc(options.lines ?? 1))
    this.align = options.align ?? 'left'
  }

  setSegments(segments: readonly StatusSegment[]): void {
    this.segments = segments
    this.cachedLines = undefined
  }

  invalidate(): void {
    this.cachedLines = undefined
  }

  render(width: number): string[] {
    const sep = typeof this.separator === 'function' ? this.separator() : this.separator
    if (this.cachedLines !== undefined && this.lastWidth === width && this.lastSep === sep) {
      return this.cachedLines
    }
    if (width <= 0) {
      this.lastWidth = width
      this.lastSep = sep
      this.cachedLines = Array.from({ length: this.lines }, () => '')
      return this.cachedLines
    }
    this.lastWidth = width
    this.lastSep = sep
    this.cachedLines = Array.from({ length: this.lines }, (_unused, index) =>
      this.fit(this.segments.filter(segment => (segment.row ?? 0) === index), width, sep))
    return this.cachedLines
  }

  /** Shrink one line's fields until it fits, then place it at the configured alignment. */
  private fit(segments: readonly StatusSegment[], width: number, sep: string): string {
    const fields = segments.filter(segment => visibleWidth(segment.text) > 0).map(segment => ({ ...segment }))
    const join = (): string => fields.map(field => field.text).join(sep)
    const order = [...fields].sort((left, right) => (right.priority ?? 0) - (left.priority ?? 0))
    for (const field of order) {
      if (visibleWidth(join()) <= width) break
      if (field.compact !== undefined) field.text = field.compact
    }
    for (const field of order) {
      if (visibleWidth(join()) <= width) break
      if ((field.priority ?? 0) > 0) fields.splice(fields.indexOf(field), 1)
    }
    // A long model or permission label must not push the other essential fields
    // off screen. Shorten the widest field before the final tiny-window clamp.
    while (visibleWidth(join()) > width && fields.length > 0) {
      const widest = fields.reduce((left, right) => visibleWidth(left.text) >= visibleWidth(right.text) ? left : right)
      const available = visibleWidth(widest.text) - (visibleWidth(join()) - width)
      if (available < 1) break
      widest.text = truncate(widest.text, available)
    }
    const line = truncate(join(), width)
    if (this.align === 'left') return line
    // The padding sits outside the escape sequences, so the styled run keeps its
    // bytes and only its starting column moves.
    const pad = Math.floor((width - visibleWidth(line)) / 2)
    return pad > 0 ? ' '.repeat(pad) + line : line
  }
}

import { Text, stripTerminalSequences, truncateToWidth, wrapTextWithAnsi, type Component } from '@earendil-works/pi-tui'
import { highlightCode } from './code-preview.js'
import { cacheKey, PreviewCache, paletteCacheTag } from './preview-cache.js'
import type { Palette } from './theme.js'

interface PreparedSourcePreview {
  readonly gutter: number
  readonly lines: Text[]
}

/** Highlights are expensive; the same source is usually rebuilt on every card update. */
const previewCache = new PreviewCache<PreparedSourcePreview>(24)

/** Drop every cached styled preview (called when the palette changes). */
export function clearSourcePreviewCache(): void { previewCache.clear() }

/** Number source lines once; wrapped continuations retain an empty number gutter. */
export class SourcePreview implements Component {
  private readonly lines: Text[]
  private readonly gutter: number

  constructor(source: string, language: string | undefined, private readonly palette: Palette) {
    const key = cacheKey(paletteCacheTag(palette), language ?? '', source)
    let prepared = previewCache.get(key)
    if (prepared === undefined) {
      const lines = wrapTextWithAnsi(highlightCode(source, language, palette), Math.max(1, source.length * 2))
      prepared = { gutter: String(lines.length).length, lines: lines.map(line => new Text(line, 0, 0)) }
      previewCache.set(key, prepared)
    }
    this.gutter = prepared.gutter
    this.lines = prepared.lines
  }

  render(width: number): string[] {
    const prefixWidth = this.gutter + 2
    return this.lines.flatMap((body, index) => {
      const lines = body.render(Math.max(1, width - prefixWidth))
      return (lines.length === 0 ? [''] : lines).map((line, wrap) => {
        const number = wrap === 0 ? String(index + 1).padStart(this.gutter) : ' '.repeat(this.gutter)
        const text = truncateToWidth(this.palette.dim(number + '  ') + line, width, '…')
        return this.palette.plain ? stripTerminalSequences(text) : text
      })
    })
  }

  invalidate(): void { for (const line of this.lines) line.invalidate() }
}

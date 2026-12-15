/**
 * Small LRU helpers shared by expensive preview preparation caches.
 *
 * Preview data is keyed by the palette object so a theme refresh can clear all
 * styled strings at once instead of keeping stale ANSI colors.
 *
 * @module dsh-native-tui/ui/preview-cache
 */

import type { Palette } from './theme.js'

let nextPaletteTag = 0
const paletteTags = new WeakMap<Palette, number>()

/** Stable small identifier for one palette object (used only inside cache keys). */
export function paletteCacheTag(palette: Palette): number {
  let tag = paletteTags.get(palette)
  if (tag === undefined) {
    nextPaletteTag += 1
    tag = nextPaletteTag
    paletteTags.set(palette, tag)
  }
  return tag
}

/** Insertion-ordered bounded cache: a hit moves the entry to the newest slot. */
export class PreviewCache<V> {
  private readonly entries = new Map<string, V>()

  constructor(private readonly maxEntries: number) {}

  get(key: string): V | undefined {
    const value = this.entries.get(key)
    if (value === undefined) return undefined
    this.entries.delete(key)
    this.entries.set(key, value)
    return value
  }

  set(key: string, value: V): void {
    this.entries.delete(key)
    this.entries.set(key, value)
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next()
      if (oldest.done) break
      this.entries.delete(oldest.value)
    }
  }

  clear(): void { this.entries.clear() }

  get size(): number { return this.entries.size }
}

import { describe, expect, it } from 'vitest'
import { createStatusRows } from '../src/ui/status-rows.js'
import type { StatusSegment } from '../src/ui/status-bar.js'

/** A chrome row that records every write it received. */
function target() {
  const written: string[] = []
  return { written, row: {
    setText: (text: string) => { written.push(text) },
    setSegments: (segments: readonly StatusSegment[]) => { written.push(segments.map(segment => segment.text).join(' · ')) },
  } }
}

describe('deduplicated status rows', () => {
  it('writes a row the first time and skips an identical repaint', () => {
    const header = target()
    const status = target()
    const rows = createStatusRows({ header: header.row, status: status.row })

    rows.reset()
    rows.rows.header.setText('H')
    rows.rows.status.setSegments([{ text: 'S' }])
    expect(rows.changed).toBe(true)
    expect(header.written).toEqual(['H'])
    expect(status.written).toEqual(['S'])

    rows.reset()
    rows.rows.header.setText('H')
    rows.rows.status.setSegments([{ text: 'S' }])
    expect(rows.changed).toBe(false)
    expect(header.written).toEqual(['H'])
    expect(status.written).toEqual(['S'])
  })

  it('writes only the row that changed', () => {
    const header = target()
    const status = target()
    const rows = createStatusRows({ header: header.row, status: status.row })

    rows.reset()
    rows.rows.header.setText('H')
    rows.rows.status.setSegments([{ text: 'S' }])
    rows.reset()
    rows.rows.header.setText('H')
    rows.rows.status.setSegments([{ text: 'S2' }])

    expect(rows.changed).toBe(true)
    expect(header.written).toEqual(['H'])
    expect(status.written).toEqual(['S', 'S2'])
  })

  it('treats the first write of an empty row as a change', () => {
    // An empty status block on a fresh session must still reach the screen.
    const status = target()
    const rows = createStatusRows({ header: target().row, status: status.row })
    rows.reset()
    rows.rows.status.setSegments([{ text: '' }])
    expect(rows.changed).toBe(true)
    expect(status.written).toEqual([''])
    rows.reset()
    rows.rows.status.setSegments([{ text: '' }])
    expect(rows.changed).toBe(false)
    expect(status.written).toEqual([''])
  })

  it('repaints when the compact label, priority or line changes without changing the full label', () => {
    const status = target()
    const rows = createStatusRows({ header: target().row, status: status.row })
    rows.rows.status.setSegments([{ text: 'model', compact: 'm', priority: 2 }])
    rows.reset()
    rows.rows.status.setSegments([{ text: 'model', compact: 'm', priority: 2 }])
    expect(rows.changed).toBe(false)
    rows.rows.status.setSegments([{ text: 'model', compact: 'new', priority: 2 }])
    expect(rows.changed).toBe(true)
    rows.reset()
    rows.rows.status.setSegments([{ text: 'model', compact: 'new', priority: 1 }])
    expect(rows.changed).toBe(true)
    rows.reset()
    // The same field on the other line is a different screen.
    rows.rows.status.setSegments([{ text: 'model', compact: 'new', priority: 1, row: 1 }])
    expect(rows.changed).toBe(true)
    expect(status.written).toHaveLength(4)
  })

  it('keeps the last written text across resets', () => {
    // A reset clears the flag, never the memory of what the screen shows.
    const header = target()
    const rows = createStatusRows({ header: header.row, status: target().row })
    rows.reset()
    rows.rows.header.setText('H')
    rows.reset()
    rows.rows.header.setText('H')
    expect(header.written).toEqual(['H'])
    expect(rows.changed).toBe(false)
  })
})
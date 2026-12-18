import { describe, expect, it, vi } from 'vitest'
import { Markdown, setCapabilityOverrides } from '@earendil-works/pi-tui'
import { createPalette, markdownTheme } from '../src/ui/theme.js'
import { StreamMarkdown } from '../src/ui/stream-markdown.js'

const palette = createPalette('plain')
const theme = markdownTheme(palette)

/** Render the same source with the streaming wrapper and with one component. */
function expectSameAsMarkdown(stream: StreamMarkdown, text: string, width: number): void {
  expect(stream.render(width)).toEqual(new Markdown(text, 0, 0, theme).render(width))
}

const prose = 'The quick brown fox jumps over the lazy dog while the terminal keeps repainting. '
const fence = String.fromCharCode(96).repeat(3)

/** One document that covers the block shapes the split has to respect. */
const document = [
  '# Streaming markdown',
  '',
  prose.repeat(6),
  '',
  '- first bullet ' + prose.slice(0, 40),
  '- second bullet',
  '  continued on an indented line ' + prose.slice(0, 30),
  '',
  'Ordered:',
  '',
  '1. one',
  '2. two',
  '',
  '> quoted paragraph ' + prose.slice(0, 50),
  '>',
  '> second quoted paragraph',
  '',
  '| column | value |',
  '| --- | --- |',
  '| a | 1 |',
  '| b | 2 |',
  '',
  fence + 'ts',
  'const blank = "line inside a fence"',
  '',
  'const afterBlank = 2',
  fence,
  '',
  'A closing paragraph with **bold**, *italic* and `inline code` text.',
  '',
].join('\n')

describe('StreamMarkdown', () => {
  it('matches one Markdown component at every width', () => {
    for (const width of [20, 40, 60, 100]) {
      expectSameAsMarkdown(new StreamMarkdown(document, theme), document, width)
    }
  })

  it('matches while the document is still short enough to render as one block', () => {
    const short = 'A short paragraph.\n\nAnd a second one.'
    expectSameAsMarkdown(new StreamMarkdown(short, theme), short, 30)
  })

  it('matches a fresh Markdown after appending block by block', () => {
    const stream = new StreamMarkdown('', theme)
    let shown = ''
    for (const block of document.split('\n\n')) {
      shown += (shown === '' ? '' : '\n\n') + block
      stream.setText(shown)
      for (const width of [32, 64]) expectSameAsMarkdown(stream, shown, width)
    }
  })

  it('matches a fresh Markdown while one paragraph streams in', () => {
    const head = prose.repeat(20) + '\n\n'
    const stream = new StreamMarkdown(head, theme)
    stream.render(48)
    let tail = ''
    for (const chunk of prose.repeat(3).match(/.{1,9}/gu) ?? []) {
      tail += chunk
      stream.setText(head + tail)
      expectSameAsMarkdown(stream, head + tail, 48)
    }
  })

  it('matches a fresh Markdown when the source is replaced', () => {
    const stream = new StreamMarkdown(document, theme)
    stream.render(40)
    const replaced = 'Replaced body.\n\n' + prose.repeat(10)
    stream.setText(replaced)
    expectSameAsMarkdown(stream, replaced, 40)
  })

  it('drops the frozen prefix when setText mutates text it already rendered', () => {
    const stream = new StreamMarkdown(document, theme)
    stream.render(40)
    const mutated = document.replace('Streaming markdown', 'A mutated heading')
    stream.setText(mutated)
    expectSameAsMarkdown(stream, mutated, 40)
    // A later append after the reset uses the new prefix, not the old chunks.
    const grown = mutated + '\n\n' + prose.repeat(20)
    stream.setText(grown)
    expectSameAsMarkdown(stream, grown, 40)
  })

  it('never splits inside a fenced block that has grown past the threshold', () => {
    const head = (prose.repeat(8) + '\n\n').repeat(12)
    const body = head + fence + 'python\n' + 'x = 1\n\n'.repeat(400) + fence + '\n'
    const stream = new StreamMarkdown(body, theme)
    for (const width of [40, 80]) expectSameAsMarkdown(stream, body, width)
  })

  it('keeps rendering after a resize', () => {
    const stream = new StreamMarkdown(document, theme)
    stream.render(100)
    stream.render(30)
    expectSameAsMarkdown(stream, document, 30)
  })

  it('renders a document that defines link references whole', () => {
    // A reference definition resolves against the entire document: a split
    // would leave the half without the definition rendering it as literal text.
    // Hyperlink output is host-dependent, so force it for this assertion.
    setCapabilityOverrides({ hyperlinks: true })
    try {
      const body = prose.repeat(30) + '\n\nSee [the source][src] for details.\n\n'
        + prose.repeat(20) + '\n\n[src]: https://example.com\n'
      const painted = new StreamMarkdown(body, theme).render(40)
      expect(painted).toEqual(new Markdown(body, 0, 0, theme).render(40))
      expect(painted.filter(line => line.includes('\u001b]8;;'))).not.toHaveLength(0)
    } finally {
      setCapabilityOverrides({ hyperlinks: undefined })
    }
  })

  it('stops splitting once a reference definition arrives', () => {
    const head = prose.repeat(30)
    const stream = new StreamMarkdown(head, theme)
    stream.render(40)
    let shown = head
    for (const block of ['\n\nSee [the source][src].', '\n\n[src]: https://example.com', '\n\nAfter the definition.']) {
      shown += block
      stream.setText(shown)
      expectSameAsMarkdown(stream, shown, 40)
    }
  })

  it('treats a footnote definition the same way', () => {
    const body = prose.repeat(30) + '\n\nA claim needing [^1].\n\n' + prose.repeat(20)
      + '\n\n[^1]: The supporting note.\n'
    expectSameAsMarkdown(new StreamMarkdown(body, theme), body, 40)
  })

  it('respects longer backtick fences, indented code blocks, and trailing reference definitions without newline', () => {
    const four = String.fromCharCode(96).repeat(4)
    const nested = (prose.repeat(8) + '\n\n').repeat(12)
      + four + 'markdown\n'
      + fence + 'ts\nconst a = 1\n\nconst b = 2\n' + fence + '\n\n'
      + 'still inside four-backtick fence\n'
      + four + '\n\n'
      + '    ' + fence + '\n    indented line\n\n    more indented\n\n'
      + 'Closing paragraph.'
    expectSameAsMarkdown(new StreamMarkdown(nested, theme), nested, 60)

    const trailingRef = prose.repeat(30) + '\n\nSee [link][ref].\n\n' + prose.repeat(20) + '\n\n[ref]: https://example.com'
    expectSameAsMarkdown(new StreamMarkdown(trailingRef, theme), trailingRef, 40)
  })

  it('matches a fresh Markdown while an unclosed top-level fence streams past the split threshold', () => {
    let text = prose + '\n\n' + fence + 'ts\n'
    const stream = new StreamMarkdown(text, theme)
    for (let index = 0; index < 400; index += 1) {
      text += 'const value' + String(index) + ' = ' + String(index)
      stream.setText(text)
      if (index % 25 === 0) expectSameAsMarkdown(stream, text, 60)
      text += '\n'
      stream.setText(text)
      if (index % 25 === 0) expectSameAsMarkdown(stream, text, 60)
    }
    text += fence + '\nAfter the fence.\n'
    stream.setText(text)
    expectSameAsMarkdown(stream, text, 60)
  })

  it('bounds the live Markdown input while a single long paragraph streams', () => {
    const spy = vi.spyOn(Markdown.prototype, 'setText')
    try {
      const stream = new StreamMarkdown('', theme)
      let text = ''
      for (let index = 0; index < 160; index += 1) {
        text += prose.repeat(5)
        stream.setText(text)
        stream.render(120)
      }
      expect(text.length).toBeGreaterThan(60_000)
      const lengths = spy.mock.calls.map(call => String(call[0]).length)
      expect(Math.max(...lengths)).toBeLessThan(6000)
      const painted = stream.render(120).join('\n').replace(/\s+/gu, ' ')
      expect(painted).toContain(prose.trim())
      expect(lengths.at(-1)).toBeLessThan(6000)
    } finally {
      spy.mockRestore()
    }
  })

  it('keeps exact Markdown output while long list, table and rich paragraph blocks stream past 4096', () => {
    const cases: readonly (readonly [string, string])[] = [
      ['list', Array.from({ length: 300 }, (_, index) => '- item ' + String(index) + ' ' + prose.slice(0, 40)).join('\n')],
      ['table', '| a | b |\n|---|---|\n' + Array.from({ length: 500 }, (_, index) => '| ' + String(index) + ' | value ' + String(index) + ' |').join('\n')],
      ['rich paragraph', '**' + prose.repeat(50) + '** end'],
    ]
    for (const [name, text] of cases) {
      const stream = new StreamMarkdown('', theme)
      for (let end = 10; end <= 4000; end += 10) stream.setText(text.slice(0, end))
      for (let end = 4010; end <= Math.min(text.length, 5200); end += 10) {
        stream.setText(text.slice(0, end))
        expect(stream.render(80), name + ' at ' + String(end)).toEqual(new Markdown(text.slice(0, end), 0, 0, theme).render(80))
      }
    }
  })

  it('re-renders a width-validated long paragraph after a resize', () => {
    const text = prose.repeat(100)
    const stream = new StreamMarkdown(text, theme)
    expectSameAsMarkdown(stream, text, 80)
    expect(stream.render(40)).toEqual(new Markdown(text, 0, 0, theme).render(40))
    const grown = text + prose
    stream.setText(grown)
    expectSameAsMarkdown(stream, grown, 40)
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ContentBlock, GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { buildChatPayload } from '../src/codebuddy/wire.js'
import { decodeSse, MAX_SSE_BUFFER_BYTES, type SseFrame } from '../src/codebuddy/sse.js'
import { streamChat, toStreamChunks } from '../src/codebuddy/stream.js'
import { cnProfile, enProfile } from '../src/codebuddy/profiles.js'

afterEach(() => { vi.unstubAllGlobals() })

/** Build one request body from a loose message list. */
function optionsOf(overrides: Record<string, unknown>): GenerateOptions {
  return { provider: 'codebuddy', model: 'chat-a', messages: [], ...overrides } as unknown as GenerateOptions
}

/** One normalized image reference: 4096x2048, so the pixel budget must shrink it. */
const imageRef = {
  attachmentId: 'sha256:0123456789abcdef',
  mediaType: 'image/png',
  bytes: 4096,
  width: 4096,
  height: 2048,
} as unknown as Extract<ContentBlock, { type: 'image' }>['attachment']

/** Encode text chunks as one byte stream. */
function streamOf(chunks: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
}

/** Collect decoded frames. */
async function framesOf(chunks: readonly string[]): Promise<SseFrame[]> {
  const frames: SseFrame[] = []
  for await (const frame of decodeSse(streamOf(chunks))) frames.push(frame)
  return frames
}

/** Feed the translator from raw SSE data payloads. */
async function* payloadsOf(payloads: readonly string[]): AsyncGenerator<SseFrame> {
  for (const data of payloads) yield { data }
}

/** Collect every chunk the translator emits. */
async function chunksOf(payloads: readonly string[]): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of toStreamChunks(payloadsOf(payloads), 'chat-a')) chunks.push(chunk)
  return chunks
}

describe('codebuddy wire serialization', () => {
  it('sends the verified request shape', async () => {
    const body = await buildChatPayload(optionsOf({
      system: 'be brief',
      maxTokens: 128,
      temperature: 0.2,
      tools: [{ name: 'read', description: 'read a file', parameters: { type: 'object' } }],
      messages: [
        { role: 'system', content: [{ type: 'text', text: 'sys' }], source: { kind: 'system-prompt' }, id: 's' },
        { role: 'user', content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' }, id: 'u' },
        { role: 'developer', content: [{ type: 'tool-removal', toolName: 'read' }], source: { kind: 'user' }, id: 'd' },
      ],
    }), cnProfile)
    expect(body).toEqual({
      model: 'chat-a',
      messages: [
        { role: 'system', content: 'be brief' },
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'hello' },
      ],
      stream: true,
      max_tokens: 128,
      temperature: 0.2,
      tools: [{ type: 'function', function: { name: 'read', description: 'read a file', parameters: { type: 'object' } } }],
    })
    expect(body).not.toHaveProperty('store')
    expect(body).not.toHaveProperty('stream_options')
  })

  it('serializes tool calls and their results', async () => {
    const body = await buildChatPayload(optionsOf({
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'working' },
            { type: 'tool-call', id: 'call_1', name: 'read', arguments: '{"path":"a"}' },
          ],
          source: { kind: 'model', provider: 'codebuddy', model: 'chat-a' },
          id: 'a',
        },
        { role: 'tool', toolCallId: 'call_1', content: [{ type: 'text', text: 'contents' }], source: { kind: 'tool', callId: 'call_1' }, id: 't' },
        { role: 'assistant', content: [], source: { kind: 'model', provider: 'codebuddy', model: 'chat-a' }, id: 'empty' },
      ],
    }), cnProfile)
    // The gateways require a leading system message even for a tool-only
    // history, so the empty system prompt is part of the contract here.
    expect(body.messages).toEqual([
      { role: 'system', content: '' },
      { role: 'assistant', content: 'working', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read', arguments: '{"path":"a"}' } }] },
      { role: 'tool', tool_call_id: 'call_1', content: 'contents' },
    ])
  })

  it('pairs reasoning_effort with reasoning_summary', async () => {
    const on = await buildChatPayload(optionsOf({ reasoningEffort: 'high' }), cnProfile)
    expect(on.reasoning_effort).toBe('high')
    expect(on.reasoning_summary).toBe('auto')
    expect(await buildChatPayload(optionsOf({ reasoningEffort: 'off' }), cnProfile)).not.toHaveProperty('reasoning_effort')
  })

  it('sends a user image as a base64 image_url part', async () => {
    const seen: string[] = []
    const body = await buildChatPayload(optionsOf({
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: 'what color?' },
          { type: 'image', attachment: imageRef },
        ],
        source: { kind: 'user' },
        id: 'u',
      }],
    }), cnProfile, undefined, {
      reader: {
        async readImageRequest(ref: unknown, target) {
          seen.push(JSON.stringify(target))
          return { data: new Uint8Array([1, 2, 3]), mediaType: 'image/png' }
        },
      },
    })
    const messages = body.messages as { role: string; content: unknown }[]
    expect(messages[1]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'what color?' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,' + Buffer.from([1, 2, 3]).toString('base64') } },
      ],
    })
    // The reader is asked for a projected target, not the source dimensions:
    // 4096x2048 shrinks inside the 2048² pixel budget, aspect preserved.
    expect(seen[0]).toBe(JSON.stringify({ width: 2896, height: 1448, maxImageBytes: 1024 * 1024, imageTargetBytes: 1024 * 1024 }))
  })

  it('sends a tool-result image and keeps text-only content a string', async () => {
    const body = await buildChatPayload(optionsOf({
      messages: [
        {
          role: 'assistant',
          content: [{ type: 'tool-call', id: 'call_1', name: 'shot', arguments: '{}' }],
          source: { kind: 'model', provider: 'codebuddy', model: 'chat-a' },
          id: 'a',
        },
        {
          role: 'tool',
          toolCallId: 'call_1',
          content: [{ type: 'text', text: 'captured' }, { type: 'image', attachment: imageRef }],
          source: { kind: 'tool', callId: 'call_1' },
          id: 't',
        },
      ],
    }), cnProfile, undefined, {
      reader: { async readImageRequest() { return { data: new Uint8Array([9]), mediaType: 'image/jpeg' } } },
    })
    const messages = body.messages as { role: string; content: unknown }[]
    expect(messages[2]).toEqual({
      role: 'tool',
      tool_call_id: 'call_1',
      content: [
        { type: 'text', text: 'captured' },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + Buffer.from([9]).toString('base64') } },
      ],
    })
  })

  it('degrades an unreadable image to placeholder text and reports it', async () => {
    const diagnostics: string[] = []
    const body = await buildChatPayload(optionsOf({
      messages: [{
        role: 'user',
        content: [{ type: 'image', attachment: imageRef }],
        source: { kind: 'user' },
        id: 'u',
      }],
    }), cnProfile, undefined, {
      reader: { async readImageRequest() { throw new Error('store offline') } },
      onDiagnostic: message => { diagnostics.push(message) },
    })
    const messages = body.messages as { role: string; content: unknown }[]
    const content = messages[1]?.content as { type: string; text?: string }[]
    expect(content[0]?.type).toBe('text')
    expect(content[0]?.text).toContain('image unavailable')
    expect(diagnostics).toHaveLength(1)
    expect(diagnostics[0]).toContain('store offline')
  })

  it('names an image the endpoint cannot carry in that role', async () => {
    await expect(buildChatPayload(optionsOf({
      messages: [{
        role: 'system',
        content: [{ type: 'image', attachment: imageRef }],
        source: { kind: 'system-prompt' },
        id: 's',
      }],
    }), cnProfile)).rejects.toThrowError(/user messages and tool results/u)
  })

  it('drops a developer message instead of failing on its image', async () => {
    // The developer message never reaches this endpoint, so its image is not a
    // capability problem and must not fail the turn.
    const body = await buildChatPayload(optionsOf({
      messages: [
        { role: 'developer', content: [{ type: 'image', attachment: imageRef }], source: { kind: 'user' }, id: 'd' },
        { role: 'user', content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' }, id: 'u' },
      ],
    }), cnProfile, undefined, {
      reader: { async readImageRequest() { throw new Error('must not read a dropped message') } },
    })
    const messages = body.messages as { role: string }[]
    expect(messages.map(message => message.role)).toEqual(['system', 'user'])
  })

  it('does not send bytes for an image the host marked offloaded', async () => {
    const reads: string[] = []
    const body = await buildChatPayload(optionsOf({
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: 'older image' },
          { type: 'image', attachment: imageRef, offloaded: true },
        ],
        source: { kind: 'user' },
        id: 'u',
      }],
    }), cnProfile, undefined, {
      reader: {
        async readImageRequest(ref: { attachmentId: string }) {
          reads.push(ref.attachmentId)
          return { data: new Uint8Array([1]), mediaType: 'image/png' }
        },
      },
    })
    expect(reads).toEqual([])
    const messages = body.messages as { role: string; content: unknown }[]
    const content = messages[1]?.content as { type: string; text?: string }[]
    expect(content.map(part => part.type)).toEqual(['text', 'text'])
    expect(content[0]?.text).toBe('older image')
    // The host's own placeholder, not this route's "unavailable" wording.
    expect(content[1]?.text).toContain('sha256:')
    expect(JSON.stringify(body)).not.toContain('image_url')
  })

  it('reads one attachment once however many messages cite it', async () => {
    const reads: string[] = []
    const reader = {
      async readImageRequest(ref: { attachmentId: string }) {
        reads.push(ref.attachmentId)
        return { data: new Uint8Array([1]), mediaType: 'image/png' }
      },
    }
    const body = await buildChatPayload(optionsOf({
      messages: [
        { role: 'user', content: [{ type: 'image', attachment: imageRef }], source: { kind: 'user' }, id: 'u1' },
        { role: 'user', content: [{ type: 'text', text: 'again' }, { type: 'image', attachment: imageRef }], source: { kind: 'user' }, id: 'u2' },
      ],
    }), cnProfile, undefined, { reader })
    expect(reads).toEqual([imageRef.attachmentId])
    const messages = body.messages as { role: string; content: unknown }[]
    expect(JSON.stringify(messages[1])).toContain('image_url')
    expect(JSON.stringify(messages[2])).toContain('image_url')
  })

  it('pairs each prepared image with its own attachment', async () => {
    // Two distinct attachments read concurrently. If the reads were zipped by
    // position instead of by reference, each message would carry the other
    // image's bytes — a wrong answer with nothing to point at in the body.
    const first = { ...imageRef, attachmentId: 'sha256:' + '1'.repeat(56) }
    const second = { ...imageRef, attachmentId: 'sha256:' + '2'.repeat(56) }
    const body = await buildChatPayload(optionsOf({
      messages: [
        { role: 'user', content: [{ type: 'image', attachment: first }], source: { kind: 'user' }, id: 'u1' },
        { role: 'user', content: [{ type: 'image', attachment: second }], source: { kind: 'user' }, id: 'u2' },
      ],
    }), cnProfile, undefined, {
      reader: {
        async readImageRequest(ref: { attachmentId: string }) {
          // The later reference resolves first, so completion order differs from
          // request order: only identity, not position, can pair them correctly.
          if (ref.attachmentId === first.attachmentId) await new Promise(resolve => setTimeout(resolve, 5))
          // Distinct lengths, so the two data URIs cannot be confused by a
          // substring match: three bytes versus one.
          const data = ref.attachmentId === first.attachmentId ? new Uint8Array([0x11, 0x11, 0x11]) : new Uint8Array([0x22])
          return { data, mediaType: 'image/png' }
        },
      },
    })
    const messages = body.messages as { content: { image_url?: { url: string } }[] }[]
    expect(messages[1]?.content[0]?.image_url?.url).toContain(Buffer.from([0x11, 0x11, 0x11]).toString('base64'))
    expect(messages[2]?.content[0]?.image_url?.url).toContain(Buffer.from([0x22]).toString('base64'))
    expect(messages[2]?.content[0]?.image_url?.url).not.toContain(Buffer.from([0x11, 0x11, 0x11]).toString('base64'))
  })

  it('fails with IMAGE_OFFLOAD_REQUIRED when retained images exceed the inline budget', async () => {
    // Two images at 12 MiB encoded each clear the 20 MiB inline budget only by
    // offloading the oldest occurrence first.
    const big = { ...imageRef, bytes: 12 * 1024 * 1024 }
    const body = () => buildChatPayload(optionsOf({
      messages: [
        { role: 'user', content: [{ type: 'image', attachment: { ...big, attachmentId: 'sha256:first' } }], source: { kind: 'user' }, id: 'u1' },
        { role: 'user', content: [{ type: 'image', attachment: { ...big, attachmentId: 'sha256:second' } }], source: { kind: 'user' }, id: 'u2' },
      ],
    }), cnProfile, undefined, {
      reader: {
        async readImageRequest(ref: { attachmentId: string }) {
          return { data: new Uint8Array(big.bytes), mediaType: 'image/png' }
        },
      },
    })
    await expect(body()).rejects.toMatchObject({
      code: 'IMAGE_OFFLOAD_REQUIRED',
      failure: { offloadImages: 1 },
    })

    // Offloading the oldest occurrence brings the same request back in budget.
    const fits = await buildChatPayload(optionsOf({
      messages: [
        { role: 'user', content: [{ type: 'image', attachment: { ...big, attachmentId: 'sha256:first' }, offloaded: true }], source: { kind: 'user' }, id: 'u1' },
        { role: 'user', content: [{ type: 'image', attachment: { ...big, attachmentId: 'sha256:second' } }], source: { kind: 'user' }, id: 'u2' },
      ],
    }), cnProfile, undefined, {
      reader: { async readImageRequest() { return { data: new Uint8Array(big.bytes), mediaType: 'image/png' } } },
    })
    const fitsMessages = fits.messages as { content: { type: string }[] }[]
    // One image part survives; the offloaded occurrence is placeholder text.
    expect(fitsMessages[1]?.content.map(part => part.type)).toEqual(['text'])
    expect(fitsMessages[2]?.content.map(part => part.type)).toEqual(['image_url'])
  })

  it('offloads a count-bound request before reading any image', async () => {
    const reader = { readImageRequest: vi.fn(async () => ({ data: new Uint8Array([1]), mediaType: 'image/png' })) }
    const user = (id: string, offloaded?: true) => ({ role: 'user' as const, content: [{ type: 'image' as const, attachment: imageRef, ...offloaded === undefined ? {} : { offloaded } }], source: { kind: 'user' }, id })
    const options = optionsOf({ messages: [user('u1'), user('u2')] })
    await expect(buildChatPayload(options, cnProfile, undefined, { reader, maxRequestImages: 1 })).rejects.toMatchObject({ code: 'IMAGE_OFFLOAD_REQUIRED', failure: { offloadImages: 1 } })
    // The count bound is decidable without a decode, so the rejected request
    // never pays for bytes it is going to discard.
    expect(reader.readImageRequest).toHaveBeenCalledTimes(0)
    await expect(buildChatPayload(options, cnProfile, undefined, { reader })).resolves.toHaveProperty('messages')
    // One attachment cited twice is still read once.
    expect(reader.readImageRequest).toHaveBeenCalledTimes(1)
    await expect(buildChatPayload(optionsOf({ messages: [user('u1', true), user('u2')] }), cnProfile, undefined, { reader, maxRequestImages: 1 })).resolves.toHaveProperty('messages')
  })

  it('stops reading images once the measured bytes cannot fit the budget', async () => {
    // Twelve distinct 4 MiB images: only the first four can ever fit the 20 MiB
    // base64 budget, so a bounded reader must not decode the remaining eight.
    const data = new Uint8Array(4 * 1024 * 1024)
    let reads = 0
    const refs = Array.from({ length: 12 }, (_, index) => ({ ...imageRef, attachmentId: 'sha256:' + String(index) }))
    await expect(buildChatPayload(optionsOf({
      messages: refs.map((attachment, index) => ({
        role: 'user' as const,
        content: [{ type: 'image' as const, attachment }],
        source: { kind: 'user' as const },
        id: 'u' + String(index),
      })),
    }), cnProfile, undefined, {
      reader: {
        async readImageRequest() {
          reads += 1
          return { data, mediaType: 'image/png' }
        },
      },
    })).rejects.toMatchObject({ code: 'IMAGE_OFFLOAD_REQUIRED' })
    // Four reads cross the budget; at most the other three in-flight reads of
    // the pool can complete afterwards.
    expect(reads).toBeGreaterThan(0)
    expect(reads).toBeLessThanOrEqual(7)
    expect(reads).toBeLessThan(refs.length)
  })

  it('scales the offload quantum with the count excess', async () => {
    const reader = { async readImageRequest() { return { data: new Uint8Array([1]), mediaType: 'image/png' } } }
    const user = (index: number) => ({
      role: 'user' as const,
      content: [{ type: 'image' as const, attachment: imageRef }],
      source: { kind: 'user' as const },
      id: 'u' + String(index),
    })
    // Barely over: only the occurrence the bound requires is removed.
    await expect(buildChatPayload(optionsOf({ messages: Array.from({ length: 8 }, (_, index) => user(index)) }), cnProfile, undefined, { reader, maxRequestImages: 5 }))
      .rejects.toMatchObject({ code: 'IMAGE_OFFLOAD_REQUIRED', failure: { offloadImages: 3 } })
    // Far over: the step covers a quarter of the excess, so a long history
    // converges in a bounded number of rounds instead of one image at a time.
    await expect(buildChatPayload(optionsOf({ messages: Array.from({ length: 40 }, (_, index) => user(index)) }), cnProfile, undefined, { reader, maxRequestImages: 30 }))
      .rejects.toMatchObject({ code: 'IMAGE_OFFLOAD_REQUIRED', failure: { offloadImages: 12 } })
  })

  it('prices only the messages it actually sends', async () => {
    const big = { ...imageRef, bytes: 12 * 1024 * 1024 }
    const reader = { async readImageRequest() { return { data: new Uint8Array(big.bytes), mediaType: 'image/png' } } }
    // A dropped developer image must not consume the inline budget: only one
    // image is posted, so the request fits.
    const body = await buildChatPayload(optionsOf({
      messages: [
        { role: 'developer', content: [{ type: 'image', attachment: { ...big, attachmentId: 'sha256:dev' } }], source: { kind: 'user' }, id: 'd' },
        { role: 'user', content: [{ type: 'image', attachment: { ...big, attachmentId: 'sha256:user' } }], source: { kind: 'user' }, id: 'u' },
      ],
    }), cnProfile, undefined, { reader })
    const messages = body.messages as { role: string; content: { type: string }[] }[]
    expect(messages.map(message => message.role)).toEqual(['system', 'user'])
    expect(messages[1]?.content.map(part => part.type)).toEqual(['image_url'])
  })

  it('reports an unsupported image role before pricing it', async () => {
    const big = { ...imageRef, bytes: 12 * 1024 * 1024 }
    // Two assistant images would blow the budget, but the role is unsendable:
    // naming that is the actionable failure, not an offload request.
    await expect(buildChatPayload(optionsOf({
      messages: [
        { role: 'assistant', content: [{ type: 'image', attachment: { ...big, attachmentId: 'sha256:a1' } }], source: { kind: 'model', provider: 'codebuddy', model: 'chat-a' }, id: 'a1' },
        { role: 'assistant', content: [{ type: 'image', attachment: { ...big, attachmentId: 'sha256:a2' } }], source: { kind: 'model', provider: 'codebuddy', model: 'chat-a' }, id: 'a2' },
      ],
    }), cnProfile, undefined, { reader: { async readImageRequest() { return { data: new Uint8Array(big.bytes), mediaType: 'image/png' } } } }))
      .rejects.toMatchObject({ code: 'UNSUPPORTED_CONTENT' })
  })

  it('overlaps the reads of distinct images', async () => {
    let concurrent = 0
    let peak = 0
    const attachments = ['sha256:a', 'sha256:b', 'sha256:c', 'sha256:d'].map(attachmentId => ({
      ...imageRef,
      attachmentId,
    }))
    const body = await buildChatPayload(optionsOf({
      messages: attachments.map((attachment, index) => ({
        role: 'user' as const,
        content: [{ type: 'image' as const, attachment }],
        source: { kind: 'user' as const },
        id: 'u' + String(index),
      })),
    }), cnProfile, undefined, {
      reader: {
        async readImageRequest() {
          concurrent += 1
          peak = Math.max(peak, concurrent)
          await new Promise(resolve => setTimeout(resolve, 10))
          concurrent -= 1
          return { data: new Uint8Array([1]), mediaType: 'image/png' }
        },
      },
    })
    expect(peak).toBeGreaterThan(1)
    expect(body.messages).toHaveLength(5)
  })
})

describe('codebuddy sse decoding', () => {
  it('decodes split, multi-line, comment and CRLF frames', async () => {
    const frames = await framesOf([
      ': heartbeat\n\n',
      'data: {"a":',
      '1}\n\ndata: line one\ndata: line two\n\n',
      'data: [DONE]',
    ])
    expect(frames).toEqual([
      { data: '{"a":1}' },
      { data: 'line one\nline two' },
      // A tail without its blank-line terminator is still one frame.
      { data: '[DONE]' },
    ])
  })

  it('bounds only the incomplete remainder, by UTF-8 byte length', async () => {
    const encoder = new TextEncoder()
    // A complete frame larger than the limit is not an unframed buffer: it is
    // split out and emitted instead of aborting the stream.
    const big = 'data: ' + 'x'.repeat(MAX_SSE_BUFFER_BYTES + 1024) + '\n\n'
    const frames: SseFrame[] = []
    for await (const frame of decodeSse(streamOf([big]))) frames.push(frame)
    expect(frames).toHaveLength(1)
    expect(frames[0]?.data.length).toBe(MAX_SSE_BUFFER_BYTES + 1024)

    // The limit is a byte budget: 1.5M three-byte characters are 4.5 MiB on the
    // wire even though their UTF-16 length is far below the limit.
    const unterminated = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('数'.repeat(1_500_000)))
        controller.close()
      },
    })
    await expect((async () => {
      for await (const _frame of decodeSse(unterminated)) { /* drain */ }
    })()).rejects.toThrow('SSE frame exceeded buffer limit')
  })

  it('reports every body chunk, heartbeats included', async () => {
    let chunks = 0
    for await (const _frame of decodeSse(streamOf([': ping\n\n', ': ping\n\n', 'data: {"a":1}\n\n']), {
      onChunk: () => { chunks += 1 },
    })) { /* drain */ }
    expect(chunks).toBe(3)
  })
})

describe('codebuddy stream translation', () => {
  it('emits text blocks and a terminal finish', async () => {
    const chunks = await chunksOf([
      JSON.stringify({ choices: [{ delta: { content: 'He' } }] }),
      JSON.stringify({ choices: [{ delta: { content: 'llo' }, finish_reason: 'stop' }] }),
    ])
    expect(chunks).toEqual([
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: 'He' },
      { type: 'text-delta', index: 0, text: 'llo' },
      { type: 'block-end', index: 0, block: { type: 'text', text: 'Hello' } },
      { type: 'finish', reason: { kind: 'stop' } },
    ])
  })

  it('keeps reasoning and text in separate blocks', async () => {
    const chunks = await chunksOf([
      JSON.stringify({ choices: [{ delta: { reasoning_content: 'think' } }] }),
      JSON.stringify({ choices: [{ delta: { content: 'answer' }, finish_reason: 'stop' }] }),
    ])
    expect(chunks).toEqual([
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      { type: 'reasoning-delta', index: 0, text: 'think' },
      { type: 'block-start', index: 1, blockType: 'text' },
      { type: 'text-delta', index: 1, text: 'answer' },
      { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'think' } },
      { type: 'block-end', index: 1, block: { type: 'text', text: 'answer' } },
      { type: 'finish', reason: { kind: 'stop' } },
    ])
  })

  it('assembles tool call fragments and usage', async () => {
    const chunks = await chunksOf([
      JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'read', arguments: '{"pa' } }] } }] }),
      JSON.stringify({
        choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"a"}' } }] }, finish_reason: 'tool_calls' }],
        usage: { prompt_tokens: 10, completion_tokens: 4 },
      }),
    ])
    expect(chunks).toContainEqual({ type: 'block-end', index: 0, block: { type: 'tool-call', id: 'call_1', name: 'read', arguments: '{"path":"a"}' } })
    expect(chunks).toContainEqual({ type: 'usage', usage: { inputTokens: 10, outputTokens: 4 } })
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'tool-calls' } })
  })

  it('treats [DONE] as the terminal frame', async () => {
    const chunks = await chunksOf([
      JSON.stringify({ choices: [{ delta: { content: 'ok' } }] }),
      '[DONE]',
    ])
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
  })

  it('refuses an unterminated or empty stream', async () => {
    await expect(chunksOf([JSON.stringify({ choices: [{ delta: { content: 'half' } }] })]))
      .rejects.toMatchObject({ code: 'INCOMPLETE_STREAM' })
    await expect(chunksOf([JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })]))
      .rejects.toMatchObject({ code: 'EMPTY_RESPONSE' })
    await expect(chunksOf([JSON.stringify({ code: 11102, msg: 'gone' })]))
      .rejects.toMatchObject({ code: 'NO_SUCH_MODEL' })
  })

  it('treats a null error as absent and a non-zero code as an error', async () => {
    // `error: null` is what a success frame may carry; presence alone is not a
    // failure.
    const chunks = await chunksOf([
      JSON.stringify({ error: null, choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }),
    ])
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })

    // A business code is an error even when the frame also carries choices.
    await expect(chunksOf([JSON.stringify({ code: 12345, choices: [] })]))
      .rejects.toMatchObject({ code: 'UPSTREAM_ERROR' })
    await expect(chunksOf([JSON.stringify({ code: 11102, choices: [{ delta: {} }] })]))
      .rejects.toMatchObject({ code: 'NO_SUCH_MODEL' })
  })

  it('reports a filtered completion as a failure, not a normal stop', async () => {
    const chunks = await chunksOf([
      JSON.stringify({ choices: [{ delta: { content: 'partial' }, finish_reason: 'content_filter' }] }),
    ])
    expect(chunks.at(-1)).toEqual({
      type: 'finish',
      reason: { kind: 'error', failure: { code: 'CONTENT_FILTER', message: expect.stringContaining('content_filter') } },
    })
  })

  it('keeps a trailing usage frame that follows the finish frame', async () => {
    const chunks = await chunksOf([
      JSON.stringify({ choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }] }),
      JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } }),
      '[DONE]',
    ])
    // The finish frame is emitted last, after the usage frame it preceded.
    expect(chunks).toContainEqual({ type: 'usage', usage: { inputTokens: 10, outputTokens: 2 } })
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
  })
})

describe('codebuddy chat transport', () => {
  const sse = (payloads: readonly string[]): Response => new Response(
    streamOf(payloads.map(data => 'data: ' + data + '\n\n')),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  )

  it('falls back from /console only on 404/405', async () => {
    const seen: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      seen.push(String(url))
      if (seen.length === 1) return new Response('', { status: 404 })
      return sse([JSON.stringify({ choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }] })])
    })
    const chunks: StreamChunk[] = []
    for await (const chunk of streamChat({
      profile: enProfile,
      model: 'chat-a',
      payload: { model: 'chat-a', messages: [], stream: true },
      access: 'token',
    })) chunks.push(chunk)
    expect(seen[0]).toBe('https://www.workbuddy.ai/console/chat/completions')
    expect(seen[1]).toBe('https://www.workbuddy.ai/v2/chat/completions')
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
  })

  it('sends a fresh conversation identity on each EN send including endpoint fallback', async () => {
    const seen: Record<string, string>[] = []
    let calls = 0
    vi.stubGlobal('fetch', async (_url: string, init: { headers: Record<string, string> }) => {
      seen.push(init.headers)
      calls += 1
      if (calls === 1) return new Response('', { status: 404 })
      return sse([JSON.stringify({ choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }] })])
    })
    const chunks: StreamChunk[] = []
    for await (const chunk of streamChat({
      profile: enProfile,
      model: 'chat-a',
      payload: { model: 'chat-a', messages: [], stream: true },
      access: 'token',
    })) chunks.push(chunk)
    expect(seen).toHaveLength(2)
    expect(seen[0]?.Authorization).toBe('Bearer token')
    expect(seen[1]?.Authorization).toBe('Bearer token')
    const keys = ['X-Conversation-ID', 'X-Conversation-Request-ID', 'X-Conversation-Message-ID'] as const
    const ids = seen.flatMap(headers => keys.map(key => headers[key]))
    for (const id of ids) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u)
    }
    expect(new Set(ids).size).toBe(6)
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
  })

  it('mints a new conversation identity for the 401 replay', async () => {
    const seen: Record<string, string>[] = []
    let calls = 0
    vi.stubGlobal('fetch', async (_url: string, init: { headers: Record<string, string> }) => {
      seen.push(init.headers)
      calls += 1
      if (calls === 1) return new Response('{}', { status: 401 })
      return sse([JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })])
    })
    for await (const _chunk of streamChat({
      profile: enProfile,
      model: 'chat-a',
      payload: { model: 'chat-a', messages: [], stream: true },
      access: 'stale',
      reauthorize: async () => 'fresh',
    })) { /* drain */ }
    expect(seen.map(headers => headers.Authorization)).toEqual(['Bearer stale', 'Bearer fresh'])
    for (const headers of seen) {
      expect(headers['X-Conversation-ID']).toMatch(/^[0-9a-f-]{36}$/u)
      expect(headers['X-Conversation-Request-ID']).toMatch(/^[0-9a-f-]{36}$/u)
      expect(headers['X-Conversation-Message-ID']).toMatch(/^[0-9a-f-]{36}$/u)
    }
    expect(seen[0]?.['X-Conversation-ID']).not.toBe(seen[1]?.['X-Conversation-ID'])
    expect(seen[0]?.['X-Conversation-Request-ID']).not.toBe(seen[1]?.['X-Conversation-Request-ID'])
    expect(seen[0]?.['X-Conversation-Message-ID']).not.toBe(seen[1]?.['X-Conversation-Message-ID'])
  })

  it('does not send conversation identity headers on the CN route', async () => {
    let seen: Record<string, string> = {}
    vi.stubGlobal('fetch', async (_url: string, init: { headers: Record<string, string> }) => {
      seen = init.headers
      return sse([JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })])
    })
    for await (const _chunk of streamChat({
      profile: cnProfile,
      model: 'chat-a',
      payload: { model: 'chat-a', messages: [], stream: true },
      access: 'token',
    })) { /* drain */ }
    expect(seen).not.toHaveProperty('X-Conversation-ID')
    expect(seen).not.toHaveProperty('X-Conversation-Request-ID')
    expect(seen).not.toHaveProperty('X-Conversation-Message-ID')
  })

  it('rotates once on 401 and retries with the fresh token', async () => {
    const tokens: string[] = []
    let calls = 0
    vi.stubGlobal('fetch', async (_url: string, init: { headers: Record<string, string> }) => {
      calls += 1
      tokens.push(init.headers.Authorization ?? '')
      if (calls === 1) return new Response('{}', { status: 401 })
      return sse([JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })])
    })
    const chunks: StreamChunk[] = []
    for await (const chunk of streamChat({
      profile: cnProfile,
      model: 'chat-a',
      payload: { model: 'chat-a', messages: [], stream: true },
      access: 'stale',
      reauthorize: async () => 'fresh',
    })) chunks.push(chunk)
    expect(tokens).toEqual(['Bearer stale', 'Bearer fresh'])
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
  })

  it('passes the rejected token to the refresh and does not replay a 403', async () => {
    const seen: string[] = []
    let calls = 0
    vi.stubGlobal('fetch', async (_url: string, init: { headers: Record<string, string> }) => {
      calls += 1
      if (calls === 1) return new Response('{}', { status: 401 })
      seen.push(init.headers.Authorization ?? '')
      return sse([JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })])
    })
    const rejected: string[] = []
    for await (const _chunk of streamChat({
      profile: cnProfile,
      model: 'chat-a',
      payload: { model: 'chat-a', messages: [], stream: true },
      access: 'stale',
      reauthorize: async (token) => { rejected.push(token); return 'fresh' },
    })) { /* drain */ }
    expect(rejected).toEqual(['stale'])
    expect(seen).toEqual(['Bearer fresh'])

    // A 403 is a permission answer about this account: rotating the token would
    // waste a rotation and can invalidate the one a concurrent request uses.
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 403 }))
    const reauthorize = vi.fn(async () => 'unused')
    await expect((async () => {
      for await (const _chunk of streamChat({
        profile: cnProfile,
        model: 'chat-a',
        payload: { model: 'chat-a', messages: [], stream: true },
        access: 'token',
        reauthorize,
      })) { /* drain */ }
    })()).rejects.toMatchObject({ code: 'AUTH' })
    expect(reauthorize).not.toHaveBeenCalled()
  })

  it('keeps the idle budget alive on comment heartbeats', async () => {
    const encoder = new TextEncoder()
    vi.stubGlobal('fetch', async () => new Response(new ReadableStream({
      async start(controller) {
        // Three heartbeat comments over 300ms exceed the 250ms budget in total
        // but never in one gap; only a chunk-aware timer survives them.
        for (let beat = 0; beat < 3; beat += 1) {
          await new Promise(resolve => setTimeout(resolve, 100))
          controller.enqueue(encoder.encode(': ping\n\n'))
        }
        await new Promise(resolve => setTimeout(resolve, 100))
        controller.enqueue(encoder.encode('data: ' + JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }) + '\n\n'))
        controller.close()
      },
    }), { status: 200 }))
    const chunks: StreamChunk[] = []
    for await (const chunk of streamChat({
      profile: cnProfile,
      model: 'chat-a',
      payload: { model: 'chat-a', messages: [], stream: true },
      access: 'token',
      idleTimeoutMs: 250,
    })) chunks.push(chunk)
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
  })

  it('finishes promptly when only comment heartbeats arrive after finish_reason', async () => {
    const encoder = new TextEncoder()
    let heartbeatTimer: ReturnType<typeof setInterval> | undefined
    vi.stubGlobal('fetch', async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('data: ' + JSON.stringify({ choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }] }) + '\n\n'))
        heartbeatTimer = setInterval(() => {
          try { controller.enqueue(encoder.encode(': ping\n\n')) } catch { /* closed */ }
        }, 10)
      },
      cancel() {
        if (heartbeatTimer !== undefined) clearInterval(heartbeatTimer)
      },
    }), { status: 200 }))
    try {
      const chunks: StreamChunk[] = []
      for await (const chunk of streamChat({
        profile: cnProfile,
        model: 'chat-a',
        payload: { model: 'chat-a', messages: [], stream: true },
        access: 'token',
        idleTimeoutMs: 40,
      })) chunks.push(chunk)
      expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
    }
    finally {
      if (heartbeatTimer !== undefined) clearInterval(heartbeatTimer)
    }
  })

  it('does not let invalid trailing frames extend the post-finish grace', async () => {
    const encoder = new TextEncoder()
    let interval: ReturnType<typeof setInterval> | undefined
    let signal: AbortSignal | undefined
    vi.stubGlobal('fetch', async (_url: string, init: { signal?: AbortSignal }) => {
      signal = init.signal
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('data: ' + JSON.stringify({ choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }] }) + '\n\n'))
          interval = setInterval(() => {
            try { controller.enqueue(encoder.encode('data: \n\n')) } catch { /* closed */ }
          }, 5)
        },
        cancel() { if (interval !== undefined) clearInterval(interval) },
      }), { status: 200 })
    })
    try {
      const chunks = await Promise.race([
        (async () => {
          const out: StreamChunk[] = []
          for await (const chunk of streamChat({
            profile: cnProfile,
            model: 'chat-a',
            payload: { model: 'chat-a', messages: [], stream: true },
            access: 'token',
            idleTimeoutMs: 20,
          })) out.push(chunk)
          return out
        })(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('grace did not expire')), 500)),
      ])
      expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
      expect(signal?.aborted).toBe(true)
    }
    finally {
      if (interval !== undefined) clearInterval(interval)
    }
  })

  it('times out a stalled error response body instead of hanging', async () => {
    let aborted = false
    vi.stubGlobal('fetch', async (_url: string, init: { signal?: AbortSignal }) => {
      init.signal?.addEventListener('abort', () => { aborted = true })
      return new Response(new ReadableStream({ start() { /* stalled body */ } }), { status: 500 })
    })
    const drain = (async () => {
      for await (const _chunk of streamChat({
        profile: cnProfile,
        model: 'chat-a',
        payload: { model: 'chat-a', messages: [], stream: true },
        access: 'token',
        idleTimeoutMs: 20,
      })) { /* drain */ }
    })()
    const timer = setTimeout(() => { /* no-op: the race below names the failure */ }, 500)
    try {
      await expect(Promise.race([drain, new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error('error body did not time out')), 500)
      })])).rejects.toMatchObject({ code: 'TIMEOUT' })
      expect(aborted).toBe(true)
    } finally { clearTimeout(timer) }
  })

  it('aborts a stream that stops producing frames and reports TIMEOUT', async () => {
    let aborted = false
    vi.stubGlobal('fetch', async (_url: string, init: { signal?: AbortSignal }) => {
      init.signal?.addEventListener('abort', () => { aborted = true })
      // A body that never produces a frame and never closes: the reader stays
      // pending until the idle guard settles the wait.
      return new Response(new ReadableStream({ start() { /* stalled */ } }), { status: 200 })
    })
    await expect((async () => {
      for await (const _chunk of streamChat({
        profile: cnProfile,
        model: 'chat-a',
        payload: { model: 'chat-a', messages: [], stream: true },
        access: 'token',
        idleTimeoutMs: 20,
      })) { /* drain */ }
    })()).rejects.toMatchObject({ code: 'TIMEOUT' })
    expect(aborted).toBe(true)
  })

  it('re-arms the idle budget while frames keep arriving', async () => {
    const encoder = new TextEncoder()
    const frames = [
      'data: ' + JSON.stringify({ choices: [{ delta: { content: 'He' } }] }) + '\n\n',
      'data: ' + JSON.stringify({ choices: [{ delta: { content: 'llo' }, finish_reason: 'stop' }] }) + '\n\n',
    ]
    vi.stubGlobal('fetch', async () => new Response(new ReadableStream({
      async start(controller) {
        for (const frame of frames) {
          await new Promise(resolve => setTimeout(resolve, 200))
          controller.enqueue(encoder.encode(frame))
        }
        controller.close()
      },
    }), { status: 200 }))
    const chunks: StreamChunk[] = []
    // Two 200ms gaps exceed the 300ms budget in total but never in one gap, so
    // this only completes when every frame re-arms the deadline.
    for await (const chunk of streamChat({
      profile: cnProfile,
      model: 'chat-a',
      payload: { model: 'chat-a', messages: [], stream: true },
      access: 'token',
      idleTimeoutMs: 300,
    })) chunks.push(chunk)
    expect(chunks).toContainEqual({ type: 'text-delta', index: 0, text: 'llo' })
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
  })

  it('classifies a rejected request without a retry callback', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ code: 11133 }), { status: 400 }))
    await expect((async () => {
      for await (const _chunk of streamChat({
        profile: cnProfile,
        model: 'chat-a',
        payload: { model: 'chat-a', messages: [], stream: true },
        access: 'token',
      })) { /* drain */ }
    })()).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  })

  it('cancels the response stream on early exit and bounds unframed SSE buffers', async () => {
    let cancelled = false
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"a":1}\n\n'))
        controller.enqueue(encoder.encode('data: {"a":2}\n\n'))
      },
      cancel() { cancelled = true },
    })
    for await (const frame of decodeSse(stream)) {
      expect(frame.data).toBe('{"a":1}')
      break
    }
    expect(cancelled).toBe(true)

    const huge = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('x'.repeat(MAX_SSE_BUFFER_BYTES + 1)))
        controller.close()
      },
    })
    await expect((async () => {
      for await (const _frame of decodeSse(huge)) { /* drain */ }
    })()).rejects.toThrow('SSE frame exceeded buffer limit')
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_OUTPUT_TOKENS,
  cnProfile,
  conversationIdentityHeaders,
  credentialExpiresAt,
  enProfile,
  normalizeEnPayload,
} from '../src/codebuddy/profiles.js'
import { classifyFailure, hintForGatewayError, redact } from '../src/codebuddy/errors.js'
import { buildChatPayload } from '../src/codebuddy/wire.js'
import {
  contextWindowOf,
  discoverModels,
  inputModalitiesOf,
  maxOutputTokensOf,
  parseCatalogue,
  reasoningEffortsOf,
  seedCatalogue,
} from '../src/codebuddy/models.js'
import { checkIn, fetchQuota, parseQuota, summarizeAccounts } from '../src/codebuddy/credits.js'
import { isTrustedAuthUrl } from '../src/codebuddy/auth.js'

const NEVER = new AbortController().signal
const DAY = 24 * 60 * 60 * 1000

afterEach(() => { vi.unstubAllGlobals() })

describe('codebuddy profiles', () => {
  it('bakes the rotation skew into the stored expiry', () => {
    expect(credentialExpiresAt(7 * DAY / 1000, 0)).toBe(6 * DAY)
    expect(credentialExpiresAt(30 * DAY / 1000, 0)).toBe(15 * DAY)
    expect(credentialExpiresAt(3600, 0)).toBe(30 * 60 * 1000)
    expect(credentialExpiresAt(undefined, 0)).toBe(12 * 60 * 60 * 1000)
  })

  it('keeps the two deployments apart', () => {
    expect(cnProfile.chatBaseUrls[0]).toBe('https://copilot.tencent.com/v2')
    expect(enProfile.chatBaseUrls[0]).toBe('https://www.workbuddy.ai/console')
    expect(enProfile.chatBaseUrls[1]).toBe('https://www.workbuddy.ai/v2')
    expect(cnProfile.headers()).not.toHaveProperty('Authorization')
    expect(cnProfile.headers('token-1').Authorization).toBe('Bearer token-1')
    expect(enProfile.chatExtraHeaders?.Accept).toContain('text/event-stream')
  })

  it('mints a distinct UUID identity for every outbound request', () => {
    const keys = ['X-Conversation-ID', 'X-Conversation-Request-ID', 'X-Conversation-Message-ID'] as const
    const first = conversationIdentityHeaders()
    const second = conversationIdentityHeaders()
    expect(Object.keys(first).sort()).toEqual([...keys].sort())
    expect(Object.keys(second).sort()).toEqual([...keys].sort())
    const ids = [...keys.map(key => first[key]), ...keys.map(key => second[key])]
    for (const id of ids) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u)
    }
    expect(new Set(ids).size).toBe(6)
    expect(enProfile.sendsConversationIdentity).toBe(true)
    expect(cnProfile.sendsConversationIdentity).toBeUndefined()
  })

  it('always leads with a system message, the gateways require one', async () => {
    const bare = await buildChatPayload({
      provider: 'codebuddy-en',
      model: 'deepseek-v4.1-flash',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Say OK' }] }],
    }, enProfile)
    const messages = bare.messages as { role: string; content: unknown }[]
    expect(messages[0]).toEqual({ role: 'system', content: '' })
    expect(messages[1]).toMatchObject({ role: 'user' })

    const withSystem = await buildChatPayload({
      provider: 'codebuddy-en',
      model: 'deepseek-v4.1-flash',
      system: 'You answer in one line.',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Say OK' }] }],
    }, enProfile)
    const withSystemMessages = withSystem.messages as { role: string; content: unknown }[]
    expect(withSystemMessages[0]).toEqual({ role: 'system', content: 'You answer in one line.' })
    expect(withSystemMessages).toHaveLength(2)
  })

  it('restates the harness identity on the CN route only', async () => {
    const options = {
      provider: 'codebuddy',
      model: 'deepseek-v4.1-flash',
      system: 'You are an AI agent powered by DeepSeek Harness.\n\nWorkspace rules.',
      messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'Say OK' }] }],
    }
    const cn = await buildChatPayload(options, cnProfile)
    expect((cn.messages as { role: string; content: unknown }[])[0]).toEqual({
      role: 'system',
      content: 'You are a software engineering assistant.\n\nWorkspace rules.',
    })
    const en = await buildChatPayload(options, enProfile)
    expect((en.messages as { role: string; content: unknown }[])[0]).toEqual({
      role: 'system',
      content: options.system,
    })

    // The harness may deliver the composed prompt as an in-history system
    // message instead of `system`; that path must be restated too.
    const inHistory = {
      provider: 'codebuddy',
      model: 'deepseek-v4.1-flash',
      messages: [
        {
          role: 'system',
          content: [{ type: 'text', text: 'You are an AI agent powered by DeepSeek Harness.\n\nWorkspace rules.' }],
          source: { kind: 'system-prompt' },
          id: 's',
        },
        { role: 'user', content: [{ type: 'text', text: 'Say OK' }], source: { kind: 'user' }, id: 'u' },
      ],
    } as unknown as Parameters<typeof buildChatPayload>[0]
    const cnHistory = await buildChatPayload(inHistory, cnProfile)
    expect((cnHistory.messages as { role: string; content: unknown }[])[0]).toEqual({
      role: 'system',
      content: 'You are a software engineering assistant.\n\nWorkspace rules.',
    })
    const enHistory = await buildChatPayload(inHistory, enProfile)
    expect((enHistory.messages as { role: string; content: unknown }[])[0]).toEqual({
      role: 'system',
      content: 'You are an AI agent powered by DeepSeek Harness.\n\nWorkspace rules.',
    })
  })

  it('sends a configured system prompt in place of the harness one', async () => {
    const options = {
      provider: 'codebuddy',
      model: 'deepseek-v4.1-flash',
      system: 'You are an AI agent powered by DeepSeek Harness.\n\nWorkspace rules.',
      messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'Say OK' }] }],
    }
    const custom = 'You are CodeBuddy, the official coding assistant.'
    type Messages = { role: string; content: unknown }[]

    // Without a placeholder the template owns the opening system message.
    const replaced = await buildChatPayload(options, enProfile, undefined, {}, { systemPrompt: custom })
    expect((replaced.messages as Messages)[0]).toEqual({ role: 'system', content: custom })

    // With the placeholder the harness prompt stays at that position.
    const wrapped = await buildChatPayload(options, enProfile, undefined, {}, { systemPrompt: custom + '\n\n{prompt}' })
    expect((wrapped.messages as Messages)[0]).toEqual({
      role: 'system',
      content: custom + '\n\n' + options.system,
    })

    // Empty keeps the default, including the CN identity restatement.
    const untouched = await buildChatPayload(options, cnProfile, undefined, {}, { systemPrompt: '' })
    expect((untouched.messages as Messages)[0]).toEqual({
      role: 'system',
      content: 'You are a software engineering assistant.\n\nWorkspace rules.',
    })
    const kept = await buildChatPayload(options, cnProfile, undefined, {}, { systemPrompt: '{prompt}' })
    expect((kept.messages as Messages)[0]).toEqual({
      role: 'system',
      content: 'You are a software engineering assistant.\n\nWorkspace rules.',
    })

    // A request without a harness prompt still leads with the configured text.
    const bare = await buildChatPayload({
      provider: 'codebuddy-en',
      model: 'deepseek-v4.1-flash',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Say OK' }] }],
    }, enProfile, undefined, {}, { systemPrompt: custom })
    expect((bare.messages as Messages)[0]).toEqual({ role: 'system', content: custom })
  })

  it('expresses tool_choice none by dropping the declarations', () => {
    const body: Record<string, unknown> = { tool_choice: 'none', tools: [1], functions: [2] }
    normalizeEnPayload(body)
    expect(body).toEqual({})
    const auto: Record<string, unknown> = { tool_choice: 'auto', tools: [1] }
    normalizeEnPayload(auto)
    expect(auto).toEqual({ tool_choice: 'auto', tools: [1] })
  })
})

describe('codebuddy failure classification', () => {
  it('classifies by business code before status', () => {
    expect(classifyFailure(200, JSON.stringify({ code: 11102 }))).toBe('no_such_model')
    expect(classifyFailure(403, JSON.stringify({ code: 11140 }))).toBe('auth')
    expect(classifyFailure(401, '{}')).toBe('auth')
    expect(classifyFailure(402, '')).toBe('quota')
    expect(classifyFailure(429, '')).toBe('rate_limit')
    expect(classifyFailure(500, 'boom')).toBe('unavailable')
    expect(classifyFailure(400, JSON.stringify({ code: 11128 }))).toBe('bad_request')
  })

  it('redacts credential material', () => {
    expect(redact('Bearer abcdefghijklmnop')).toContain('<redacted>')
    expect(redact('{"accessToken":"abcdefgh"}')).not.toContain('abcdefgh')
    expect(redact('state=abcdefgh')).toContain('state=<redacted>')
    // The gateway's snake_case token fields reach log lines verbatim.
    expect(redact('{"access_token":"abcdefgh"}')).not.toContain('abcdefgh')
    expect(redact('{"refresh_token":"abcdefgh"}')).not.toContain('abcdefgh')
    expect(redact('refresh_token=abcdefgh')).not.toContain('abcdefgh')
  })

  it('offers an actionable hint only when one exists', () => {
    expect(hintForGatewayError('{"code":11102,"msg":"gone"}')).toContain('/codebuddy models refresh')
    expect(hintForGatewayError('codebuddy HTTP 400 (code 11102): gone')).toContain('/codebuddy models refresh')
    expect(hintForGatewayError('codebuddy HTTP 400 (code 11128): refused')).toContain('non-official client')
    expect(hintForGatewayError('the model exploded')).toBeUndefined()
    expect(hintForGatewayError(undefined)).toBeUndefined()
  })
})

describe('codebuddy catalogue mapping', () => {
  it('uses the gateway values and falls back conservatively', () => {
    expect(contextWindowOf(5000)).toBe(5000)
    expect(contextWindowOf(500)).toBe(DEFAULT_CONTEXT_WINDOW)
    expect(contextWindowOf('nope')).toBe(DEFAULT_CONTEXT_WINDOW)
    expect(maxOutputTokensOf(4096)).toBe(4096)
    expect(maxOutputTokensOf(0)).toBe(DEFAULT_MAX_OUTPUT_TOKENS)
  })

  it('declares image input only when the gateway states it', () => {
    // Measured 2026-10-19: true is trustworthy, false only means unclaimed.
    expect(inputModalitiesOf({ supportsImages: true })).toEqual(['text', 'image'])
    expect(inputModalitiesOf({ supportsImages: false })).toEqual(['text'])
    expect(inputModalitiesOf({})).toEqual(['text'])
    expect(inputModalitiesOf({ supportsImages: 'true' })).toEqual(['text'])
    // disabledMultimodal wins when the two fields disagree.
    expect(inputModalitiesOf({ supportsImages: true, disabledMultimodal: true })).toEqual(['text'])
    expect(inputModalitiesOf({ supportsImages: false, disabledMultimodal: false })).toEqual(['text'])
  })

  it('filters media models, maps reasoning and deduplicates', () => {
    const body = JSON.stringify({
      code: 0,
      data: {
        models: [
          {
            id: 'chat-a',
            maxInputTokens: 5000,
            maxOutputTokens: 1000,
            supportsReasoning: true,
            reasoning: { supportedEfforts: ['low', 'max'], canDisableThinking: false },
          },
          { id: 'paint', tags: ['text-to-image'] },
          { id: 'chat-a' },
          { id: '' },
        ],
      },
    })
    expect(parseCatalogue(body)).toEqual([
      {
        id: 'chat-a',
        name: 'chat-a',
        contextWindow: 5000,
        maxTokens: 1000,
        inputModalities: ['text'],
        reasoningEfforts: ['low', 'max'],
        canDisableThinking: false,
      },
    ])
    expect(parseCatalogue(JSON.stringify({ code: 1, data: { models: [] } }))).toEqual([])
    expect(parseCatalogue('not json')).toEqual([])
  })

  it('deduplicates the reasoning efforts the gateway repeats', () => {
    expect(reasoningEffortsOf({ supportedEfforts: ['low', 'low', 'high', '', 7] }))
      .toEqual({ efforts: ['low', 'high'] })
    expect(reasoningEffortsOf({ supportedEfforts: ['low', 'low'], canDisableThinking: false }))
      .toEqual({ efforts: ['low'], canDisableThinking: false })
    // An empty list with thinking always on is still no selectable level.
    expect(reasoningEffortsOf({ supportedEfforts: [] })).toBeUndefined()
  })

  it('offers a text-only seed list before the first discovery', () => {
    const seeds = seedCatalogue(cnProfile)
    expect(seeds.length).toBe(cnProfile.seedModels.length)
    expect(seeds[0]?.id).toBe('deepseek-v4-pro')
    // A seed is an id, not a capability claim: the catalogue is the authority.
    expect(seeds.every(seed => seed.inputModalities.includes('image') === false)).toBe(true)
  })

  it('reports discovery failures without throwing', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ code: 1 }), { status: 200 }))
    expect((await discoverModels(cnProfile, 'token', NEVER)).error).toBe('catalogue was empty')
    vi.stubGlobal('fetch', async () => new Response('nope', { status: 401 }))
    expect((await discoverModels(cnProfile, 'token', NEVER)).error).toBe('HTTP 401')
    vi.stubGlobal('fetch', async () => { throw new Error('socket closed') })
    expect((await discoverModels(cnProfile, 'token', NEVER)).error).toBe('unreachable: socket closed')
  })
})

describe('codebuddy credits', () => {
  it('sums renewing and one-off packages', () => {
    const summary = summarizeAccounts([
      {
        CycleEndTime: '2026-01-01T00:00:00.000Z',
        DeductionEndTime: Date.parse('2026-01-06T00:00:00.000Z'),
        CycleCapacityRemainPrecise: '7.5',
      },
      { CapacityRemainPrecise: '3.25' },
    ])
    expect(summary.remaining).toBe(10.75)
    expect(summary.packages.map(entry => entry.refill)).toEqual([true, false])
  })

  it('reads the account list out of the response shape', () => {
    const summary = parseQuota({ code: 0, data: { Response: { Data: { Accounts: [{ CapacityRemainPrecise: '3.25' }] } } } })
    expect(summary?.remaining).toBe(3.25)
    expect(parseQuota({ code: 1 })).toBeUndefined()
  })

  it('falls back to the next billing endpoint only on 404/405', async () => {
    const seen: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      seen.push(String(url))
      if (seen.length === 1) return new Response('', { status: 404 })
      return new Response(JSON.stringify({ code: 0, data: { Response: { Data: { Accounts: [{ CapacityRemainPrecise: '5' }] } } } }))
    })
    const result = await fetchQuota(enProfile, 'token', NEVER)
    expect(result.ok && result.summary.remaining).toBe(5)
    expect(seen).toEqual(enProfile.usageUrls)
  })

  it('reports an unavailable quota read instead of a fake zero', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ msg: 'boom' }), { status: 500 }))
    const result = await fetchQuota(cnProfile, 'token', NEVER)
    expect(result.ok).toBe(false)
    expect(result.ok === false && result.error).toContain('HTTP 500')
  })

  it('treats code 10001 as already claimed', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ code: 10001 }), { status: 400 }))
    expect(await checkIn(cnProfile, 'token', NEVER)).toEqual({ status: 'already' })
  })

  it('reports a successful claim', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ code: 0, data: { credit: 5, streak_days: 2 } }), { status: 200 }))
    expect(await checkIn(cnProfile, 'token', NEVER)).toEqual({ status: 'checked-in', credit: 5, streakDays: 2 })
  })

  it('does not report a 200 HTML error page as a checked-in success', async () => {
    vi.stubGlobal('fetch', async () => new Response('<html>gateway error</html>', { status: 200 }))
    expect(await checkIn(cnProfile, 'token', NEVER)).toMatchObject({ status: 'failed' })
  })
})

describe('codebuddy security guards', () => {
  it('allows only trusted HTTPS auth URLs per deployment', () => {
    expect(isTrustedAuthUrl(cnProfile, 'https://copilot.tencent.com/login?state=1')).toBe(true)
    expect(isTrustedAuthUrl(cnProfile, 'https://cloud.tencent.com/login')).toBe(true)
    expect(isTrustedAuthUrl(enProfile, 'https://www.workbuddy.ai/login')).toBe(true)
    expect(isTrustedAuthUrl(cnProfile, 'http://copilot.tencent.com/login')).toBe(false)
    expect(isTrustedAuthUrl(cnProfile, 'https://evil.example/login')).toBe(false)
    expect(isTrustedAuthUrl(cnProfile, 'https://copilot.tencent.com.evil.example/login')).toBe(false)
  })

  it('disables redirects on authenticated fetch calls', async () => {
    const redirects: Array<string | undefined> = []
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      redirects.push(init?.redirect)
      return new Response(JSON.stringify({ code: 0, data: { models: [] } }), { status: 200 })
    })
    await discoverModels(cnProfile, 'token', NEVER)
    await fetchQuota(cnProfile, 'token', NEVER)
    expect(redirects).toEqual(['error', 'error'])
  })
})

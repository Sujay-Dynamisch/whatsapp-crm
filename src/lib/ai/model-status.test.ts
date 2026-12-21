import { describe, expect, it, vi, afterEach } from 'vitest'

vi.mock('./provider-status', () => ({ recordProviderStatus: vi.fn(async () => {}) }))

import { primaryIsDown, type StatusRow } from './model-status'
import { parseRateLimit, parseResetDuration } from './providers/shared'
import { generateReply } from './generate'
import { recordProviderStatus } from './provider-status'
import type { AiConfig } from './types'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.mocked(recordProviderStatus).mockClear()
})

describe('rate-limit headers', () => {
  it('reads Groq durations', () => {
    expect(parseResetDuration('24h0m0s')).toBe(86_400_000)
    expect(parseResetDuration('2m59.56s')).toBe(179_560)
    expect(parseResetDuration('864ms')).toBe(864)
    expect(parseResetDuration('')).toBeNull()
    expect(parseResetDuration(null)).toBeNull()
  })

  it('reads the Groq headers (requests per day)', () => {
    const now = new Date('2026-12-21T10:00:00Z')
    const h = new Headers({
      'x-ratelimit-limit-requests': '100',
      'x-ratelimit-remaining-requests': '0',
      'x-ratelimit-reset-requests': '14m24s',
      'x-ratelimit-limit-tokens': '8000',
      'x-ratelimit-remaining-tokens': '7990',
    })
    expect(parseRateLimit(h, now)).toEqual({
      limitRequests: 100,
      remainingRequests: 0,
      resetRequestsAt: '2026-12-21T10:14:24.000Z',
      limitTokens: 8000,
      remainingTokens: 7990,
    })
    expect(parseRateLimit(new Headers())).toBeNull()
    expect(parseRateLimit(undefined)).toBeNull()
  })
})

describe('primaryIsDown', () => {
  const now = new Date('2026-12-21T10:00:00Z')
  const row = (o: Partial<StatusRow>): StatusRow => ({
    provider: 'groq', model: 'm', limit_requests: 100, remaining_requests: 50, reset_requests_at: null,
    last_ok_at: null, last_error_at: null, last_error: null, updated_at: now.toISOString(), ...o,
  })
  it('out of daily requests until the reset', () => {
    expect(primaryIsDown(row({ remaining_requests: 0, reset_requests_at: '2026-12-21T10:10:00Z' }), now)).toBe(true)
    expect(primaryIsDown(row({ remaining_requests: 0, reset_requests_at: '2026-12-21T09:50:00Z' }), now)).toBe(false)
  })
  it('last call failed and none succeeded since', () => {
    expect(primaryIsDown(row({ last_ok_at: '2026-12-21T09:00:00Z', last_error_at: '2026-12-21T09:30:00Z' }), now)).toBe(true)
    expect(primaryIsDown(row({ last_ok_at: '2026-12-21T09:40:00Z', last_error_at: '2026-12-21T09:30:00Z' }), now)).toBe(false)
    expect(primaryIsDown(null, now)).toBe(false)
  })
})

describe('generateReply records status and keeps context on fallback', () => {
  const cfg: AiConfig = {
    provider: 'groq', model: 'openai/gpt-oss-20b', apiKey: 'gk', baseUrl: null, systemPrompt: null, isActive: true,
    autoReplyEnabled: true, autoReplyMaxPerConversation: 3, handoffAgentId: null, embeddingsApiKey: null,
    accountId: 'acct-1',
    fallback: { provider: 'openai', model: 'gpt-backup', baseUrl: null, apiKey: 'sk' },
  }
  it('429 on the free model → backup answers with the same prompt + history; both recorded', async () => {
    const limited = {
      ok: false, status: 429, json: async () => ({ error: { message: 'Rate limit reached (RPD)' } }),
      headers: new Headers({ 'x-ratelimit-limit-requests': '100', 'x-ratelimit-remaining-requests': '0', 'x-ratelimit-reset-requests': '10m0s' }),
    } as unknown as Response
    const ok = { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'Hi from backup' } }] }), headers: new Headers() } as unknown as Response
    const fetchMock = vi.fn().mockResolvedValueOnce(limited).mockResolvedValueOnce(ok)
    vi.stubGlobal('fetch', fetchMock)
    const messages = [{ role: 'user' as const, content: 'first' }, { role: 'assistant' as const, content: 'reply' }, { role: 'user' as const, content: 'second' }]
    const out = await generateReply({ config: cfg, systemPrompt: 'SYS', messages })
    expect(out).toMatchObject({ text: 'Hi from backup', provider: 'openai', usedFallback: true })
    const body = (i: number) => JSON.parse(fetchMock.mock.calls[i][1].body)
    // Same system prompt and the same 3 turns go to both models.
    expect(JSON.stringify(body(0).messages)).toContain('second')
    expect(JSON.stringify(body(1)).includes('SYS')).toBe(true)
    expect(JSON.stringify(body(1)).includes('first') && JSON.stringify(body(1)).includes('second')).toBe(true)
    const calls = vi.mocked(recordProviderStatus).mock.calls.map((c) => c[0])
    expect(calls[0]).toMatchObject({ accountId: 'acct-1', provider: 'groq', rateLimit: { remainingRequests: 0, limitRequests: 100 } })
    expect(calls[0].error).toBeTruthy()
    expect(calls[1]).toMatchObject({ accountId: 'acct-1', provider: 'openai', error: null })
  })
})

describe('backgroundAiConfig', () => {
  it('background jobs use the paid backup, with the free model as their backup', async () => {
    const { backgroundAiConfig } = await import('./config')
    const base: AiConfig = {
      provider: 'groq', model: 'free', apiKey: 'gk', baseUrl: null, systemPrompt: null, isActive: true,
      autoReplyEnabled: true, autoReplyMaxPerConversation: 3, handoffAgentId: null, embeddingsApiKey: null, accountId: 'a',
      fallback: { provider: 'openai', model: 'paid', baseUrl: null, apiKey: 'sk' },
    }
    expect(backgroundAiConfig(base)).toMatchObject({
      provider: 'openai', model: 'paid', apiKey: 'sk', accountId: 'a',
      fallback: { provider: 'groq', model: 'free', apiKey: 'gk' },
    })
    const noBackup = { ...base, fallback: null }
    expect(backgroundAiConfig(noBackup)).toBe(noBackup)
  })
})

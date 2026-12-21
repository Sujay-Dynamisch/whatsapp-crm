import { AiError, type AiUsage, type ChatMessage, type RateLimitInfo } from '../types'
import { getT } from '@/lib/i18n/translate'

const t = getT('LibErrors')

// ============================================================
// Bits shared by the OpenAI + Anthropic adapters.
// ============================================================

export interface ProviderArgs {
  apiKey: string
  model: string
  systemPrompt: string
  messages: ChatMessage[]
  timeoutMs: number
  /** Custom OpenAI-compatible base URL; omitted for native providers. */
  baseUrl?: string | null
}

/**
 * Coerce a provider's usage block into our normalized `AiUsage`, tolerant
 * of missing/partial fields (providers differ and older API versions may
 * omit counts). Returns null when there's nothing usable, so logging can
 * distinguish "no usage reported" from "zero tokens". `total` falls back
 * to prompt + completion when the provider doesn't send it (Anthropic).
 */
export function normalizeUsage(raw: {
  prompt?: unknown
  completion?: unknown
  total?: unknown
}): AiUsage | null {
  const num = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0
  const promptTokens = num(raw.prompt)
  const completionTokens = num(raw.completion)
  const total = num(raw.total)
  const totalTokens = total > 0 ? total : promptTokens + completionTokens
  if (promptTokens === 0 && completionTokens === 0 && totalTokens === 0) {
    return null
  }
  return { promptTokens, completionTokens, totalTokens }
}

/** Map a fetch rejection (timeout / DNS / offline) to a typed AiError. */
export function toNetworkError(err: unknown): AiError {
  if (err instanceof DOMException && err.name === 'TimeoutError') {
    return new AiError(t('ai.timeout'), {
      code: 'timeout',
      status: 504,
    })
  }
  const msg = err instanceof Error ? err.message : String(err)
  return new AiError(t('ai.unreachable', { message: msg }), {
    code: 'network_error',
    status: 502,
  })
}

/**
 * Provider error bodies come in several shapes:
 *   { error: { message } }        OpenAI, Anthropic, Groq, OpenRouter, DeepSeek
 *   [ { error: { message } } ]    Gemini (OpenAI-compatible endpoint)
 *   { error: "…" }                xAI
 *   { detail: "…" } / { message } Mistral, Cerebras
 */
export function extractErrorDetail(body: unknown): string {
  const b = (Array.isArray(body) ? body[0] : body) as
    | { error?: { message?: unknown } | string; detail?: unknown; message?: unknown }
    | null
    | undefined
  if (!b || typeof b !== 'object') return ''
  if (typeof b.error === 'string') return b.error
  if (b.error && typeof b.error.message === 'string') return b.error.message
  if (typeof b.detail === 'string') return b.detail
  if (typeof b.message === 'string') return b.message
  return ''
}

/** Build a typed AiError from a non-2xx provider response, pulling the
 *  provider's own error message out of the JSON body when present. */
export async function providerHttpError(
  provider: string,
  res: Response,
): Promise<AiError> {
  let detail = ''
  try {
    detail = extractErrorDetail(await res.json())
  } catch {
    // Non-JSON error body — fall back to the status line.
  }

  const { status } = res
  // Gemini and xAI answer a bad key with 400 rather than 401/403;
  // recognise them by message so "Test key" still says "invalid key".
  const looksLikeBadKey = status === 400 && /api[ _-]?key/i.test(detail)
  const code =
    status === 401 || status === 403 || looksLikeBadKey
      ? 'invalid_key'
      : status === 429
        ? 'rate_limited'
        : 'provider_error'
  const base =
    code === 'invalid_key'
      ? t('ai.invalidKey', { provider })
      : code === 'rate_limited'
        ? t('ai.rateLimited', { provider })
        : t('ai.apiError', { provider, status: String(status) })

  const err = new AiError(detail ? `${base}: ${detail}` : base, {
    code,
    // Surface an auth failure as 401 so the settings "Test key" button
    // can show "invalid key"; everything else is an upstream 502.
    status: code === 'invalid_key' ? 401 : 502,
  })
  err.rateLimit = parseRateLimit(res.headers)
  return err
}

/** "24h0m0s" / "2m59.5s" / "864ms" → milliseconds (null if unreadable). */
export function parseResetDuration(raw: string | null): number | null {
  if (!raw) return null
  const re = /(\d+(?:\.\d+)?)(ms|h|m|s)/g
  let ms = 0
  let hit = false
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    hit = true
    const n = Number(m[1])
    ms += m[2] === 'h' ? n * 3_600_000 : m[2] === 'm' ? n * 60_000 : m[2] === 's' ? n * 1000 : n
  }
  return hit ? Math.round(ms) : null
}

/** The x-ratelimit-* headers (Groq / OpenAI style); null when none were sent. */
export function parseRateLimit(headers: Headers | null | undefined, now: Date = new Date()): RateLimitInfo | null {
  if (!headers || typeof headers.get !== 'function') return null
  const num = (k: string) => {
    const v = headers.get(k)
    const n = v == null || v === '' ? NaN : Number(v)
    return Number.isFinite(n) ? n : null
  }
  const info: RateLimitInfo = {
    limitRequests: num('x-ratelimit-limit-requests'),
    remainingRequests: num('x-ratelimit-remaining-requests'),
    resetRequestsAt: null,
    limitTokens: num('x-ratelimit-limit-tokens'),
    remainingTokens: num('x-ratelimit-remaining-tokens'),
  }
  const resetMs = parseResetDuration(headers.get('x-ratelimit-reset-requests'))
  if (resetMs != null) info.resetRequestsAt = new Date(now.getTime() + resetMs).toISOString()
  return info.limitRequests == null && info.remainingRequests == null && info.limitTokens == null ? null : info
}

/**
 * Collapse consecutive same-role turns into one (joined with blank
 * lines). Anthropic requires strictly alternating roles; merging is
 * also harmless for OpenAI and keeps the transcript compact.
 */
export function mergeConsecutive(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = []
  for (const m of messages) {
    const last = out[out.length - 1]
    if (last && last.role === m.role) {
      last.content = `${last.content}\n\n${m.content}`
    } else {
      out.push({ role: m.role, content: m.content })
    }
  }
  return out
}

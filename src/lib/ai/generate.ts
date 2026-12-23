import {
  AiError,
  type AiConfig,
  type AiUsage,
  type ChatMessage,
  type GenerateResult,
  type RateLimitInfo,
} from './types'
import { HANDOFF_SENTINEL, PAYMENT_CLAIM_SENTINEL, aiRequestTimeoutMs } from './defaults'
import { generateOpenAi } from './providers/openai'
import { generateAnthropic } from './providers/anthropic'
import { generateOpenAiCompatible } from './providers/openai-compatible'
import { AI_PROVIDER_INFO, isAiProvider } from './providers/registry'
import { toWhatsAppFormat } from './whatsapp-format'
import { recordProviderStatus } from './provider-status'

export interface GenerateArgs {
  config: AiConfig
  /** Fully-built system prompt (see `buildSystemPrompt`). */
  systemPrompt: string
  /** Recent conversation turns, oldest first. */
  messages: ChatMessage[]
  /** Return the model's text untouched (no WhatsApp formatting / JSON unwrap) — the admin Assistant. */
  raw?: boolean
}

/**
 * Generate the next reply from the account's configured provider.
 * Dispatches to the right adapter, then parses the handoff sentinel out
 * of the raw text. Throws `AiError` on any provider/network failure.
 */
export async function generateReply(args: GenerateArgs): Promise<GenerateResult> {
  // Primary first; on any failure (quota / rate limit / bad key / timeout /
  // provider error) retry once on the backup provider (migration 096).
  // Both attempts get the SAME system prompt and conversation history, so
  // switching to the backup keeps the full context. Each attempt records
  // the provider's rate-limit status (free quota left) for the AI page.
  const { accountId } = args.config
  try {
    const out = await generateOnce(args)
    if (accountId) void recordProviderStatus({ accountId, provider: args.config.provider, model: args.config.model, rateLimit: lastRateLimit(out), error: null })
    return { ...out, provider: args.config.provider, model: args.config.model, usedFallback: false }
  } catch (err) {
    if (accountId) void recordProviderStatus({ accountId, provider: args.config.provider, model: args.config.model, rateLimit: err instanceof AiError ? err.rateLimit ?? null : null, error: err })
    const fb = args.config.fallback
    if (!fb) throw err
    console.warn(
      `[ai] primary ${args.config.provider}:${args.config.model} failed (${err instanceof AiError ? err.code : 'error'}) — using backup ${fb.provider}:${fb.model}`,
    )
    const out = await generateOnce({
      ...args,
      config: { ...args.config, provider: fb.provider, model: fb.model, baseUrl: fb.baseUrl, apiKey: fb.apiKey, fallback: null, accountId: undefined },
    })
    if (accountId) void recordProviderStatus({ accountId, provider: fb.provider, model: fb.model, rateLimit: lastRateLimit(out), error: null })
    return { ...out, provider: fb.provider, model: fb.model, usedFallback: true }
  }
}

async function generateOnce(args: GenerateArgs): Promise<GenerateResult> {
  const { config, systemPrompt, messages } = args
  const timeoutMs = aiRequestTimeoutMs()
  const providerArgs = {
    apiKey: config.apiKey,
    model: config.model,
    systemPrompt,
    messages,
    timeoutMs,
    baseUrl: config.baseUrl,
  }

  const info = isAiProvider(config.provider) ? AI_PROVIDER_INFO[config.provider] : null
  if (!info) {
    throw new AiError(`Unsupported AI provider: ${config.provider}`, {
      code: 'unsupported_provider',
      status: 400,
    })
  }

  let result: { text: string; usage: AiUsage | null; rateLimit?: RateLimitInfo | null }
  switch (info.adapter) {
    case 'openai':
      result = await generateOpenAi(providerArgs)
      break
    case 'anthropic':
      result = await generateAnthropic(providerArgs)
      break
    case 'openai_compatible':
      // Catalogue providers use their fixed URL; the "OpenAI-compatible"
      // provider uses the account's own (SSRF-checked) base URL.
      result = info.baseUrl
        ? await generateOpenAiCompatible({ ...providerArgs, baseUrl: info.baseUrl, providerLabel: info.label, trusted: true })
        : await generateOpenAiCompatible({ ...providerArgs, providerLabel: info.label })
      break
  }

  const parsed = args.raw ? { text: result.text.trim(), handoff: false, usage: result.usage } : parseGeneration(result.text, result.usage)
  if (result.rateLimit) RATE_LIMITS.set(parsed, result.rateLimit)
  return parsed
}

// Rate-limit headers travel beside the result (not on it), so callers and
// tests see the same GenerateResult shape as before.
const RATE_LIMITS = new WeakMap<GenerateResult, RateLimitInfo>()
const lastRateLimit = (out: GenerateResult) => RATE_LIMITS.get(out) ?? null

/**
 * Split the raw model output into `{ text, handoff, usage }`. The
 * sentinel can appear alone or trailing a partial reply; either way we
 * treat the turn as a handoff and strip the marker from any remaining
 * text. `usage` is passed straight through (null when the provider
 * didn't report it).
 */
export function parseGeneration(
  raw: string,
  usage: AiUsage | null = null,
): GenerateResult {
  const paymentClaim = raw.includes(PAYMENT_CLAIM_SENTINEL)
  // A payment claim is NOT a handoff: the AI keeps replying (the caller is alerted).
  let handoff = raw.includes(HANDOFF_SENTINEL)
  let text = raw.split(PAYMENT_CLAIM_SENTINEL).join('').split(HANDOFF_SENTINEL).join('').trim()
  // Prompts written for n8n-style parsers make the model answer as
  // `{"intent": …, "reply": "…", "requires_human": …}`. Never send that
  // JSON to a customer — unwrap the reply and honour requires_human.
  const structured = parseStructuredReply(text)
  if (structured) {
    text = structured.reply
    handoff = handoff || structured.requiresHuman
  }
  // Models write Markdown (**bold**); WhatsApp uses *bold*.
  return { text: toWhatsAppFormat(text), handoff, ...(paymentClaim ? { paymentClaim } : {}), usage }
}

function parseStructuredReply(
  text: string,
): { reply: string; requiresHuman: boolean } | null {
  const body = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  if (!body.startsWith('{') || !body.endsWith('}')) return null
  try {
    const obj = JSON.parse(body) as Record<string, unknown>
    if (typeof obj.reply !== 'string') return null
    return { reply: obj.reply.trim(), requiresHuman: obj.requires_human === true }
  } catch {
    return null
  }
}

import { supabaseAdmin } from './admin-client'
import type { AiProvider, RateLimitInfo } from './types'

/**
 * Remember the last thing each AI provider told us (migration 120): the
 * rate-limit headers (Groq free tier = requests per DAY) and the last
 * error. The AI page shows it as "free replies left today".
 *
 * Best-effort and fire-and-forget: never throws, never slows a reply.
 */
export async function recordProviderStatus(args: {
  accountId: string
  provider: AiProvider
  model: string
  rateLimit: RateLimitInfo | null
  error: unknown
}): Promise<void> {
  try {
    const now = new Date().toISOString()
    const row: Record<string, unknown> = {
      account_id: args.accountId,
      provider: args.provider,
      model: args.model,
      updated_at: now,
    }
    if (args.rateLimit) {
      row.limit_requests = args.rateLimit.limitRequests
      row.remaining_requests = args.rateLimit.remainingRequests
      row.reset_requests_at = args.rateLimit.resetRequestsAt
      row.limit_tokens = args.rateLimit.limitTokens
      row.remaining_tokens = args.rateLimit.remainingTokens
    }
    if (args.error) {
      row.last_error_at = now
      row.last_error = (args.error instanceof Error ? args.error.message : String(args.error)).slice(0, 500)
    } else {
      row.last_ok_at = now
    }
    const { error } = await supabaseAdmin().from('ai_provider_status').upsert(row, { onConflict: 'account_id,provider,model' })
    if (error) console.warn('[ai status] save failed:', error.message)
  } catch (err) {
    console.warn('[ai status] save threw:', err instanceof Error ? err.message : err)
  }
}

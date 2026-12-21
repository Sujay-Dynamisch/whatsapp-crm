import type { SupabaseClient } from '@supabase/supabase-js'
import { decrypt } from '@/lib/whatsapp/encryption'
import type { AiConfig } from './types'
import { isAiProvider } from './providers/registry'

interface AiConfigRow {
  provider: AiConfig['provider']
  model: string
  base_url: string | null
  api_key: string
  system_prompt: string | null
  is_active: boolean
  auto_reply_enabled: boolean
  auto_reply_max_per_conversation: number
  handoff_agent_id: string | null
  embeddings_api_key: string | null
  fallback_enabled?: boolean | null
  fallback_provider?: string | null
  fallback_model?: string | null
  fallback_base_url?: string | null
  fallback_api_key?: string | null
}

const BASE_COLUMNS =
  'provider, model, base_url, api_key, system_prompt, is_active, auto_reply_enabled, auto_reply_max_per_conversation, handoff_agent_id, embeddings_api_key'
const CONFIG_COLUMNS =
  'provider, model, base_url, api_key, system_prompt, is_active, auto_reply_enabled, auto_reply_max_per_conversation, handoff_agent_id, embeddings_api_key, fallback_enabled, fallback_provider, fallback_model, fallback_base_url, fallback_api_key'

/**
 * Load and decrypt the account's AI config for *use* (draft or
 * auto-reply). Returns `null` when there's no row or the master switch
 * (`is_active`) is off — both mean "AI is not available", which callers
 * treat identically. Throws only if the stored key can't be decrypted
 * (mismatched `ENCRYPTION_KEY`), so that distinct failure surfaces
 * rather than looking like "not configured".
 *
 * Works with any client: pass the RLS-scoped SSR client from a
 * dashboard route, or the service-role admin client from the webhook.
 */
export async function loadAiConfig(
  db: SupabaseClient,
  accountId: string,
  opts: { requireActive?: boolean } = {},
): Promise<AiConfig | null> {
  const { requireActive = true } = opts
  const load = (columns: string) => db.from('ai_configs').select(columns).eq('account_id', accountId).maybeSingle()
  let { data, error } = await load(CONFIG_COLUMNS)
  // Before migration 096 the backup columns don't exist — keep working without them.
  if (error && /fallback_/.test(error.message)) ({ data, error } = await load(BASE_COLUMNS))

  if (error) throw error
  if (!data) return null

  const row = data as unknown as AiConfigRow
  // The Playground passes requireActive:false so an admin can test the
  // agent before flipping the master switch on.
  if (requireActive && !row.is_active) return null
  // Defensive: the column is NOT NULL, but a partial write / manual DB
  // edit could leave it empty. Treat a missing key as "not configured"
  // rather than letting decrypt() throw on null.
  if (!row.api_key) return null

  // The embeddings key is optional and independent of the chat key —
  // a corrupt/undecryptable one should downgrade to lexical KB, not
  // take down draft/auto-reply, so decrypt failures are swallowed here.
  let embeddingsApiKey: string | null = null
  if (row.embeddings_api_key) {
    try {
      embeddingsApiKey = decrypt(row.embeddings_api_key)
    } catch {
      // Not silent — a rotated/mismatched ENCRYPTION_KEY here means
      // semantic search quietly stops working, so leave a breadcrumb.
      console.error(
        `[ai config] embeddings key for account ${accountId} could not be decrypted — check ENCRYPTION_KEY; semantic search is disabled until it is re-entered.`,
      )
      embeddingsApiKey = null
    }
  }

  return {
    provider: row.provider,
    model: row.model,
    baseUrl: row.base_url,
    apiKey: decrypt(row.api_key),
    systemPrompt: row.system_prompt,
    isActive: row.is_active,
    autoReplyEnabled: row.auto_reply_enabled,
    autoReplyMaxPerConversation: row.auto_reply_max_per_conversation,
    handoffAgentId: row.handoff_agent_id,
    embeddingsApiKey,
    accountId,
    fallback: loadFallback(row, accountId),
  }
}

/** Backup provider (096) — null when off, incomplete or undecryptable. */
function loadFallback(row: AiConfigRow, accountId: string): AiConfig['fallback'] {
  if (!row.fallback_enabled || !row.fallback_provider || !row.fallback_model || !row.fallback_api_key) return null
  if (!isAiProvider(row.fallback_provider)) return null
  try {
    return {
      provider: row.fallback_provider,
      model: row.fallback_model,
      baseUrl: row.fallback_base_url ?? null,
      apiKey: decrypt(row.fallback_api_key),
    }
  } catch {
    console.error(`[ai config] backup AI key for account ${accountId} could not be decrypted — re-enter it in AI settings.`)
    return null
  }
}

/**
 * Load + decrypt just the embeddings key, independent of `is_active`.
 * Used by the knowledge-base ingest routes so the KB gets embedded (and
 * semantic search works) whenever an embeddings key is present, even if
 * the assistant's master switch is currently off.
 *
 * Returns `{ key, corrupt }`: `key` is null when there's no key OR it
 * can't be decrypted; `corrupt` distinguishes those cases so callers can
 * warn ("a key is set but unusable") rather than silently indexing
 * lexical-only and reporting success.
 */
export async function loadEmbeddingsKey(
  db: SupabaseClient,
  accountId: string,
): Promise<{ key: string | null; corrupt: boolean }> {
  const { data, error } = await db
    .from('ai_configs')
    .select('embeddings_api_key')
    .eq('account_id', accountId)
    .maybeSingle()
  if (error || !data?.embeddings_api_key) return { key: null, corrupt: false }
  try {
    return { key: decrypt(data.embeddings_api_key), corrupt: false }
  } catch {
    console.error(
      `[ai config] embeddings key for account ${accountId} could not be decrypted — check ENCRYPTION_KEY.`,
    )
    return { key: null, corrupt: true }
  }
}

/**
 * Config for background AI jobs (callback / opt-out intent, translation,
 * voice-note summaries): run them on the BACKUP (paid) model when one is
 * set, with the main model as their backup. The main model is often a
 * free key with a small daily request limit (Groq: 100/day) — it is kept
 * for the replies leads actually read.
 */
export function backgroundAiConfig(config: AiConfig): AiConfig {
  const fb = config.fallback
  if (!fb) return config
  return {
    ...config,
    provider: fb.provider,
    model: fb.model,
    baseUrl: fb.baseUrl,
    apiKey: fb.apiKey,
    fallback: { provider: config.provider, model: config.model, baseUrl: config.baseUrl, apiKey: config.apiKey },
  }
}

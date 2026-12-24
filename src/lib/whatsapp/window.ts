import type { SupabaseClient } from '@supabase/supabase-js'

const WINDOW_MS = 24 * 3600_000

/** WhatsApp's 24-hour rule: did the customer message us in the last 24 hours? */
export async function windowOpen(db: SupabaseClient, conversationId: string): Promise<boolean> {
  const since = new Date(Date.now() - WINDOW_MS).toISOString()
  const { data: conv } = await db
    .from('conversations')
    .select('last_customer_message_at')
    .eq('id', conversationId)
    .maybeSingle()
  const last = Date.parse(String((conv as { last_customer_message_at?: string | null } | null)?.last_customer_message_at ?? ''))
  if (Number.isFinite(last) && last >= Date.now() - WINDOW_MS) return true
  // Fallback when the column lags: any customer message in the window.
  const { data: recent } = await db
    .from('messages')
    .select('id')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'customer')
    .gte('created_at', since)
    .limit(1)
  return Boolean(recent?.length)
}

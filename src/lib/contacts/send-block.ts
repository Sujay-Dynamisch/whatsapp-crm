// Why a lead must not get a message, from their tags. Used by the AI
// Assistant's message card (to show it) and by /api/whatsapp/send (to
// enforce it for messages that come from that card).

import type { SupabaseClient } from '@supabase/supabase-js';

import { BOT_TAG } from './bot-detect';
import { NOT_ON_WHATSAPP_TAG } from './not-on-whatsapp';
import { UNSUBSCRIBE_TAG_NAME } from './unsubscribe';

export type SendBlock = 'unsubscribed' | 'not_on_whatsapp' | 'bot';

export const SEND_BLOCK_TEXT: Record<SendBlock, string> = {
  unsubscribed: 'This lead unsubscribed, so they can’t be messaged.',
  not_on_whatsapp: 'This number is not on WhatsApp. Call them instead.',
  bot: 'This number is a bot, so it can’t be messaged.',
};

export function sendBlockFromTags(names: string[]): SendBlock | null {
  const has = (tag: string) => names.some((n) => n.trim().toLowerCase() === tag);
  if (has(UNSUBSCRIBE_TAG_NAME)) return 'unsubscribed';
  if (has(NOT_ON_WHATSAPP_TAG)) return 'not_on_whatsapp';
  if (has(BOT_TAG)) return 'bot';
  return null;
}

/** Block per contact. Throws when the tags can't be read: never assume "allowed". */
export async function sendBlocks(db: SupabaseClient, contactIds: string[]): Promise<Map<string, SendBlock>> {
  const out = new Map<string, SendBlock>();
  if (!contactIds.length) return out;
  const { data, error } = await db.from('contact_tags').select('contact_id, tags(name)').in('contact_id', contactIds);
  if (error) throw new Error(`contact tags: ${error.message}`);
  const names = new Map<string, string[]>();
  for (const r of (data ?? []) as { contact_id: string; tags: { name?: string } | { name?: string }[] | null }[]) {
    const tag = Array.isArray(r.tags) ? r.tags[0] : r.tags;
    names.set(r.contact_id, [...(names.get(r.contact_id) ?? []), tag?.name ?? '']);
  }
  for (const [id, list] of names) {
    const block = sendBlockFromTags(list);
    if (block) out.set(id, block);
  }
  return out;
}

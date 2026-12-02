// ============================================================
// Automated numbers (bots) talking to our bot.
//
// Some registered numbers belong to businesses whose WhatsApp auto-replies
// (greeting / away messages, menu bots). Our AI and journey answer them,
// they answer back — an endless, paid, useless loop.
//
// Decided only on strong, combined evidence from the last 24h of typed
// text in the conversation (button taps never count — people tap fast):
//   * instant  — a long reply (40+ chars) within 2s of our message; nobody
//                reads and types that fast. 3+ times = bot.
//   * repeats  — the identical long text (20+ chars) again and again
//                (auto-responders repeat themselves). 3+ = bot, or 2 + any
//                other signal.
//   * phrases  — auto-reply wording ("thank you for contacting us",
//                "this is an automated message", "business hours" …):
//                never enough alone; counts with instant / repeats.
// Bot → tag `bot_detected`, AI auto-reply off, live journey runs stopped,
// and it joins the "do not message" list (unsubscribe.ts). Removing the
// tag (contact page) undoes it; 24h-old evidence no longer counts.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import { NOT_ON_WHATSAPP_TAG } from './not-on-whatsapp';

export const BOT_TAG = 'bot_detected';
export const BOT_REASON = 'Automated number (bot) — not a person';

const WINDOW_MS = 24 * 3600_000;
const INSTANT_MS = 2_000;
const INSTANT_MIN_CHARS = 40;
const REPEAT_MIN_CHARS = 20;

const AUTO_REPLY_PATTERNS: RegExp[] = [
  /thank(s| you) for (contacting|reaching out|your (message|enquiry|inquiry|interest)|messaging|writing)/i,
  /we('| wi)ll (get back|respond|reply|revert|contact you)/i,
  /(this is an?|it'?s an?) (automated|auto[- ]?generated|automatic) (message|reply|response)/i,
  /\bauto[- ]?(reply|response|responder)\b/i,
  /\b(business|office|working|support) hours\b/i,
  /\b(currently|presently) (unavailable|away|closed|offline|out of (the )?office)\b/i,
  /\bout of (the )?office\b/i,
  /\bdo not reply to this\b/i,
  /please (select|choose|pick) (an?|one|the) (option|number)/i,
  /\b(reply|type|press|send) (with )?(a )?(number|1|menu|hi|#)\b.{0,40}\b(option|menu|for)\b/i,
  /\bmain menu\b/i,
  /\bpowered by\b/i,
  /\b(pvt\.?|private) (ltd|limited)\b/i,
];

export function looksLikeAutoReply(text: string): boolean {
  return AUTO_REPLY_PATTERNS.some((re) => re.test(text));
}

export interface ChatMessage {
  sender_type: string;
  content_type: string | null;
  content_text: string | null;
  created_at: string;
}

export interface BotVerdict {
  bot: boolean;
  instant: number;
  repeats: number;
  phrases: number;
  reason: string | null;
}

/** Pure scoring over a conversation's messages (any order). */
export function scoreBot(messages: ChatMessage[], now = new Date()): BotVerdict {
  const since = now.getTime() - WINDOW_MS;
  const msgs = messages
    .filter((m) => Date.parse(m.created_at) >= since)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  let instant = 0;
  let phrases = 0;
  const seen = new Map<string, number>();
  const typed: { key: string; auto: boolean; fast: boolean }[] = [];
  let lastOutboundAt: number | null = null;
  for (const m of msgs) {
    const at = Date.parse(m.created_at);
    if (m.sender_type !== 'customer') {
      lastOutboundAt = at;
      continue;
    }
    // Typed text only: button taps / media are a person's quick actions.
    if ((m.content_type ?? 'text') !== 'text') continue;
    const text = (m.content_text ?? '').trim();
    // Placeholders for content we can't show ("[Unsupported message type …]") prove nothing.
    if (!text || /^\[unsupported/i.test(text)) continue;
    const fast = lastOutboundAt !== null && at - lastOutboundAt >= 0 && at - lastOutboundAt <= INSTANT_MS && text.length >= INSTANT_MIN_CHARS;
    const auto = looksLikeAutoReply(text);
    if (fast) instant++;
    if (auto) phrases++;
    const key = text.toLowerCase().replace(/\s+/g, ' ');
    if (text.length >= REPEAT_MIN_CHARS) seen.set(key, (seen.get(key) ?? 0) + 1);
    typed.push({ key, auto, fast });
  }
  const repeats = Math.max(0, ...seen.values());
  // A business number with an auto-reply can still have a person behind it
  // ("Want to know your fee structure"): one human-looking message — not
  // auto wording, not repeated, not instant — means it is NOT a bot.
  const human = typed.filter((t) => !t.auto && !t.fast && (seen.get(t.key) ?? 0) < 2).length;
  let reason: string | null = null;
  if (human > 0) return { bot: false, instant, repeats, phrases, reason };
  if (instant >= 3) reason = `${instant} long replies within 2s of our messages`;
  else if (repeats >= 3) reason = `the same message received ${repeats} times`;
  else if (repeats >= 2 && (instant >= 1 || phrases >= 1)) reason = 'a repeated auto-reply';
  else if (phrases >= 2 && instant >= 1) reason = 'auto-reply wording with instant replies';
  return { bot: reason !== null, instant, repeats, phrases, reason };
}

async function tagIdFor(db: SupabaseClient, accountId: string, create: boolean): Promise<string | null> {
  const { data } = await db.from('tags').select('id').eq('account_id', accountId).ilike('name', BOT_TAG).maybeSingle();
  if (data?.id || !create) return (data?.id as string | undefined) ?? null;
  const { data: acct } = await db.from('accounts').select('owner_user_id').eq('id', accountId).maybeSingle();
  const { data: made } = await db
    .from('tags')
    .insert({ account_id: accountId, user_id: acct?.owner_user_id ?? null, name: BOT_TAG, color: '#9333ea' })
    .select('id')
    .single();
  return (made?.id as string | undefined) ?? null;
}

/**
 * Called for every inbound message before any automatic reply. Returns
 * true when the contact is (now) a known bot — skip the journey, flows,
 * automations and the AI for this message. Never throws (false on error).
 */
export async function checkAndMarkBot(
  db: SupabaseClient,
  args: { accountId: string; contactId: string; conversationId: string },
  now = new Date()
): Promise<boolean> {
  try {
    const tagId = await tagIdFor(db, args.accountId, false);
    if (tagId) {
      const { data: has } = await db.from('contact_tags').select('contact_id').eq('contact_id', args.contactId).eq('tag_id', tagId).maybeSingle();
      if (has) return true;
    }
    const { data: msgs } = await db
      .from('messages')
      .select('sender_type, content_type, content_text, created_at')
      .eq('conversation_id', args.conversationId)
      .gte('created_at', new Date(now.getTime() - WINDOW_MS).toISOString())
      .order('created_at', { ascending: false })
      .limit(60);
    const verdict = scoreBot((msgs ?? []) as ChatMessage[], now);
    if (!verdict.bot) return false;

    const id = tagId ?? (await tagIdFor(db, args.accountId, true));
    if (id) await db.from('contact_tags').upsert({ contact_id: args.contactId, tag_id: id }, { onConflict: 'contact_id,tag_id', ignoreDuplicates: true });
    await db.from('conversations').update({ ai_autoreply_disabled: true }).eq('id', args.conversationId);
    await db
      .from('journey_enrollments')
      .update({ status: 'exited', wait_kind: null, locked_at: null, next_run_at: null, last_error: BOT_REASON, completed_at: now.toISOString() })
      .eq('contact_id', args.contactId)
      .eq('status', 'waiting'); // a run mid-step stops at its next step (engine stopReason)
    console.warn(`[bot-detect] contact ${args.contactId} marked as bot: ${verdict.reason}`);
    return true;
  } catch (err) {
    console.warn('[bot-detect] check failed:', err instanceof Error ? err.message : err);
    return false;
  }
}

/** Tags that mean "never send automatic messages" besides unsubscribe. */
export const NO_AUTO_MESSAGE_TAGS = [NOT_ON_WHATSAPP_TAG, BOT_TAG];

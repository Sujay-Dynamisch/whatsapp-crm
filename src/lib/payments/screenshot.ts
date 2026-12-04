// ============================================================
// Payment screenshot from a lead (WhatsApp image).
//
// The image is described by the account's OpenAI vision model
// (src/lib/ai/vision.ts — receipts start with "PAYMENT RECEIPT:"). A
// successful receipt:
//   * tags the contact `payment_screenshot` — a journey exit tag, so the
//     webinar journey (follow-ups, payment nudges) stops at once;
//   * notifies their caller (or owners/admins) to verify & record the
//     payment — the same "Says they paid" alert the AI raises, which the
//     AI's live facts read as SAID THEY PAID.
// It never marks the lead paid: a screenshot can't be verified here.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import { loadAiConfig } from '@/lib/ai/config';
import { describeImageMessage } from '@/lib/ai/vision';
import { ensureTag, stopRunsExitingOnTag } from '@/lib/payments/tracking';

export const PAYMENT_SCREENSHOT_TAG = 'payment_screenshot';

const NOT_DONE = /\b(fail(ed|ure)?|declined|pending|processing|unsuccessful|cancel(l)?ed|reversed|refund(ed)?|not (successful|completed|paid))\b/i;

/** A vision description of a SUCCESSFUL payment receipt (not failed / pending). */
export function isSuccessfulPaymentReceipt(description: string | null | undefined): boolean {
  const d = String(description ?? '').trim();
  return /^payment receipt\b/i.test(d) && !NOT_DONE.test(d);
}

/** "Says they paid — verify & record the payment" to their caller (or owners/admins); once per 24h. */
export async function notifyPaymentClaim(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
  conversationId: string,
  title = 'Says they paid — verify & record the payment'
): Promise<void> {
  const { count } = await db
    .from('notifications')
    .select('id', { count: 'exact', head: true })
    .eq('contact_id', contactId)
    .eq('type', 'payment_click')
    .like('title', 'Says they paid%')
    .gte('created_at', new Date(Date.now() - 24 * 3600e3).toISOString());
  if ((count ?? 0) > 0) return;
  const { data: contact } = await db.from('contacts').select('assigned_caller_id').eq('id', contactId).maybeSingle();
  const { error } = await db.rpc('notify_callback_owner', {
    p_account_id: accountId,
    p_contact_id: contactId,
    p_conversation_id: conversationId,
    p_caller: (contact?.assigned_caller_id as string | null | undefined) ?? null,
    p_type: 'payment_click',
    p_title: title,
  });
  if (error) console.warn('[payments] payment-claim notification failed:', error.message);
}

/**
 * Check an inbound customer image; a successful payment receipt tags the
 * lead, stops their journey and alerts the team. Returns true when it was
 * one. Never throws.
 */
export async function handlePaymentScreenshot(
  db: SupabaseClient,
  args: { accountId: string; contactId: string; conversationId: string; messageId: string; ownerUserId: string; now?: Date }
): Promise<boolean> {
  try {
    const config = await loadAiConfig(db, args.accountId);
    if (!config) return false;
    const description = await describeImageMessage(db, config, args.messageId);
    if (!isSuccessfulPaymentReceipt(description)) return false;

    const tagId = await ensureTag(db, args.accountId, args.ownerUserId, PAYMENT_SCREENSHOT_TAG);
    await db.from('contact_tags').upsert({ contact_id: args.contactId, tag_id: tagId }, { onConflict: 'contact_id,tag_id', ignoreDuplicates: true });
    await stopRunsExitingOnTag(db, {
      accountId: args.accountId,
      contactId: args.contactId,
      tagId,
      reason: 'Sent a payment screenshot',
      now: args.now ?? new Date(),
    });
    await notifyPaymentClaim(db, args.accountId, args.contactId, args.conversationId, 'Says they paid (sent a payment screenshot) — verify & record the payment');
    return true;
  } catch (err) {
    console.warn('[payments] payment screenshot check failed:', err instanceof Error ? err.message : err);
    return false;
  }
}

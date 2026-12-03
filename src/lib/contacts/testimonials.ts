// ============================================================
// Approved testimonials, sent directly — not left to the AI.
//
// The journey Settings step holds the approved text (testimonials_text).
// The journey sends it on its menu buttons; any OTHER "send testimonials"
// message (journey ended, typed in chat, a closed lead) used to reach the
// AI, which did not reliably send it. Now the webhook answers such a
// request with the exact approved text itself (no LLM call), and the AI
// stays out of it. No text configured → the AI answers as before.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

export const RESULTS_DISCLAIMER = '_Results may vary from person to person._';

/** Asking for testimonials / success stories / reviews / proof (typos included). */
const REQUEST =
  /\b(testi?[nm]oni?als?|testimonial|testi\s*monials?|success\s*stor(y|ies)|transformation\s*stor(y|ies)|client\s*stor(y|ies)|reviews?|before\s*(and|&|\/)?\s*after|proof|results?\s+of\s+(your|other)|real\s+results?)\b/i;

export function isTestimonialRequest(text: string | null | undefined): boolean {
  const t = (text ?? '').trim();
  return t.length > 0 && t.length <= 200 && REQUEST.test(t);
}

/** The approved testimonials from the account's live journey Settings (null if none / placeholder). */
export async function approvedTestimonials(db: SupabaseClient, accountId: string): Promise<string | null> {
  const { data } = await db.from('journeys').select('graph').eq('account_id', accountId).eq('status', 'active');
  for (const j of data ?? []) {
    const nodes = (j.graph as { nodes?: { type: string; config?: { assignments?: { key?: string; value?: unknown }[] } }[] } | null)?.nodes ?? [];
    for (const n of nodes) {
      if (n.type !== 'set_variable') continue;
      const hit = (n.config?.assignments ?? []).find((a) => a.key === 'testimonials_text');
      const v = typeof hit?.value === 'string' ? hit.value.trim() : '';
      if (v && !/PASTE/i.test(v)) return v;
    }
  }
  return null;
}

/** The message sent for a testimonials request. */
export function testimonialsMessage(text: string): string {
  return text.includes('Results may vary') ? text : `${text}\n\n${RESULTS_DISCLAIMER}`;
}

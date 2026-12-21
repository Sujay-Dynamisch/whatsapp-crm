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

/**
 * Testimonial videos (Supabase Storage bucket "testimonials", public, 720p,
 * under WhatsApp's 16 MB). Originals: wacrm-backups/testimonials-originals.
 * Order: smallest first. "(part 2)" is never sent before its "(part 1)".
 */
export const TESTIMONIAL_VIDEOS: { name: string; mb: number; url: string }[] = [
  { name: "Nishant Shrivastava", mb: 3.1, url: "https://rctzkssadmngmclragzw.supabase.co/storage/v1/object/public/testimonials/e4b32ef09e5390d137db1fbe.mp4" },
  { name: "Firoz Khan", mb: 4.2, url: "https://rctzkssadmngmclragzw.supabase.co/storage/v1/object/public/testimonials/62feef69d16088379308b3ce.mp4" },
  { name: "Snehal Ji", mb: 8.5, url: "https://rctzkssadmngmclragzw.supabase.co/storage/v1/object/public/testimonials/1da84a9df9d00648dbd605b5.mp4" },
  { name: "Pawan Yadhav (part 2)", mb: 9.4, url: "https://rctzkssadmngmclragzw.supabase.co/storage/v1/object/public/testimonials/1563ffd7c2d503c2f36ccb90.mp4" },
  { name: "A.K. Pandey", mb: 9.8, url: "https://rctzkssadmngmclragzw.supabase.co/storage/v1/object/public/testimonials/2e4cd830d4c9a1388ee2a72d.mp4" },
  { name: "Jaydeep Patel", mb: 10.3, url: "https://rctzkssadmngmclragzw.supabase.co/storage/v1/object/public/testimonials/dc618acd27858bd3299d8cac.mp4" },
  { name: "Pawan Yadhav (part 1)", mb: 11.8, url: "https://rctzkssadmngmclragzw.supabase.co/storage/v1/object/public/testimonials/dfc0d32175c6f453fb82f0b1.mp4" },
];
/** First batch: 3 videos, in random order (per lead), from the smallest 4 (part 2 excluded). */
export const TESTIMONIAL_FIRST = 3;
export const TESTIMONIAL_POOL = 4;

/**
 * The first batch for a lead: 3 of the smallest 4 videos (no "part 2"), in an
 * order seeded by the lead (same as the journey's "Pick testimonial videos").
 */
export function firstTestimonialVideos(key: string): { name: string; url: string }[] {
  const pool = TESTIMONIAL_VIDEOS.filter((v) => !/part 2/i.test(v.name)).slice(0, TESTIMONIAL_POOL);
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619) >>> 0;
  for (let i = pool.length - 1; i > 0; i--) {
    h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0;
    const j = h % (i + 1);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, TESTIMONIAL_FIRST).map(({ name, url }) => ({ name, url }));
}

/** The message sent for a testimonials request. */
export function testimonialsMessage(text: string): string {
  return text.includes('Results may vary') ? text : `${text}\n\n${RESULTS_DISCLAIMER}`;
}

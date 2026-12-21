// ============================================================
// Testimonial videos, sent directly — not left to the AI.
//
// Any "send testimonials" message the journey does not handle (typed in
// chat, journey ended, a closed lead) is answered here by the webhook with
// the same videos the journey sends — 3 first, then "Want to see more?",
// then one at a time. No Instagram text, no LLM call.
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

/** Order for a lead (same as the journey's "Pick testimonial videos"): 3 of the
 * smallest 4 (no "part 2") in a lead-seeded order, the 4th, then the rest by
 * size with each "part 2" right after its "part 1". */
export function testimonialOrder(key: string): { name: string; url: string }[] {
  const isPart2 = (v: { name: string }) => /part 2/i.test(v.name);
  const pool: typeof TESTIMONIAL_VIDEOS = [];
  const rest: typeof TESTIMONIAL_VIDEOS = [];
  for (const v of TESTIMONIAL_VIDEOS) (pool.length < TESTIMONIAL_POOL && !isPart2(v) ? pool : rest).push(v);
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619) >>> 0;
  for (let i = pool.length - 1; i > 0; i--) {
    h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0;
    const j = h % (i + 1);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const tail = rest.filter((v) => !isPart2(v));
  for (const v of rest.filter(isPart2)) {
    const base = v.name.replace(/ \(part 2\)/i, '');
    const at = tail.findIndex((k) => k.name.indexOf(base) === 0);
    tail.splice(at < 0 ? tail.length : at + 1, 0, v);
  }
  return [...pool, ...tail].map(({ name, url }) => ({ name, url }));
}

/** The first batch for a lead (same 3 the journey picks). */
export function firstTestimonialVideos(key: string): { name: string; url: string }[] {
  return testimonialOrder(key).slice(0, TESTIMONIAL_FIRST);
}

/** Caption on every testimonial video; also how already-sent videos are recognised. */
export const testimonialCaption = (name: string) => `⭐ ${name}`;

/**
 * What to send next, given the captions of videos this lead already got:
 * 3 the first time, then one at a time, never one they have seen.
 * `more` alternates like the journey's button (Yes, show more / Show next video).
 */
export function nextTestimonialVideos(key: string, sentCaptions: string[]) {
  const seen = new Set(sentCaptions.map((c) => c.replace(/^⭐\s*/, '').trim()));
  const order = testimonialOrder(key);
  const unseen = order.filter((v) => !seen.has(v.name));
  const done = order.length - unseen.length;
  const now = unseen.slice(0, done === 0 ? TESTIMONIAL_FIRST : 1);
  return { now, left: unseen.length - now.length, more: (done + now.length) % 2 ? 'Yes, show more' : 'Show next video' };
}

/** "Yes, show more" / "Show next video" (the buttons) or typed "more videos" / "next video". */
const MORE = /^\s*(yes[,!.]?\s*)?(show\s*(me\s*)?(more|next)(\s*(videos?|stor(y|ies)))?|next\s*(videos?|stor(y|ies))|more\s*(videos?|stor(y|ies)))\s*[.!😊🙏]*\s*$/iu;
export function isMoreVideosRequest(text: string | null | undefined): boolean {
  const t = (text ?? '').trim();
  return t.length > 0 && t.length <= 40 && MORE.test(t);
}

export const TESTIMONIAL_MORE_TEXT = `Want to see more success stories? 😊\n\n${RESULTS_DISCLAIMER}`;
export const testimonialDoneText = (name: string) =>
  `That's all our stories for now, ${name} 😊\n\nReady to start your own journey?\n\n${RESULTS_DISCLAIMER}`;

/**
 * Wait until WhatsApp reports these messages delivered (or failed), at most
 * `timeoutMs`. Videos reach the phone later than text — WhatsApp fetches
 * each file first — so "Want to see more?" waits for them. Never throws.
 */
export async function waitForDelivery(
  db: SupabaseClient,
  waMessageIds: string[],
  opts: { timeoutMs?: number; everyMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<boolean> {
  const ids = waMessageIds.filter(Boolean);
  if (!ids.length) return true;
  const { timeoutMs = 30_000, everyMs = 2_000 } = opts;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let waited = 0; ; waited += everyMs) {
    try {
      const { data } = await db.from('messages').select('status').in('message_id', ids).in('status', ['delivered', 'read', 'failed']);
      if ((data ?? []).length >= ids.length) return true;
    } catch {
      // keep waiting; give up at the timeout
    }
    if (waited >= timeoutMs) return false;
    await sleep(everyMs);
  }
}

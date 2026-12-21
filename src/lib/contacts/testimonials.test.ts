import { describe, expect, it } from 'vitest';

import type { SupabaseClient } from '@supabase/supabase-js';

import { isMoreVideosRequest, isTestimonialRequest, nextTestimonialVideos, testimonialOrder, waitForDelivery } from './testimonials';

describe('isTestimonialRequest', () => {
  it('recognises requests seen in real chats (typos included)', () => {
    for (const t of [
      'Want to see testimonials',
      'See testimonials',
      'Send testimonials',
      'Please share the testinonials links',
      'Can you share success stories?',
      'Any reviews?',
      'Show me before and after',
      'I want proof',
    ]) expect(isTestimonialRequest(t), t).toBe(true);
  });

  it('ordinary messages are not testimonial requests', () => {
    for (const t of ['Ready to Join', 'Request a callback', 'What is the fee?', 'I missed it', 'ok', '', 'Tomorrow 9 am']) {
      expect(isTestimonialRequest(t), t).toBe(false);
    }
  });

  it('long messages are left to the AI (they may ask more than one thing)', () => {
    expect(isTestimonialRequest(`testimonials ${'x'.repeat(220)}`)).toBe(false);
  });
});

describe('isMoreVideosRequest', () => {
  it('the buttons and typed "more" are recognised', () => {
    for (const t of ['Yes, show more', 'Show next video', 'show more', 'More videos', 'next video', 'Show me more stories'])
      expect(isMoreVideosRequest(t), t).toBe(true);
  });
  it('other messages are not', () => {
    for (const t of ['yes', 'Ready to Join', 'Talk to my team', 'show me the payment link', '', 'more info about fees'])
      expect(isMoreVideosRequest(t), t).toBe(false);
  });
});

describe('testimonial videos', () => {
  it('the webhook picks the same first 3 as the journey, all under WhatsApp’s 16 MB', async () => {
    const { firstTestimonialVideos, TESTIMONIAL_VIDEOS } = await import('./testimonials');
    const { testimonialVideosCode } = await import('../../../scripts/swapnil/journey-graph');
    for (const id of ['c1', 'c2', '2f0c1b9e-7a44-4d0e-9a51-2c6b8d0e1f23']) {
      const out = new Function('$input', testimonialVideosCode)({ contact: { id }, nodes: {}, now: '2026-12-21T10:00:00Z' });
      expect(firstTestimonialVideos(id).map((v) => v.url)).toEqual([out.v1, out.v2, out.v3]);
    }
    expect(TESTIMONIAL_VIDEOS.every((v) => v.mb < 16 && v.url.startsWith('https://'))).toBe(true);
  });

  it('the full order matches the journey (one at a time after the first 3)', async () => {
    const { testimonialVideosCode } = await import('../../../scripts/swapnil/journey-graph');
    for (const id of ['c1', 'c2', '2f0c1b9e-7a44-4d0e-9a51-2c6b8d0e1f23']) {
      const out = new Function('$input', testimonialVideosCode)({ contact: { id }, nodes: {}, now: '2026-12-21T10:00:00Z' });
      const urls = testimonialOrder(id).map((v) => v.url);
      expect(urls).toHaveLength(7);
      const names = testimonialOrder(id).map((v) => v.name);
      expect(names.indexOf('Pawan Yadhav (part 2)')).toBe(names.indexOf('Pawan Yadhav (part 1)') + 1);
      expect(urls.slice(0, 3)).toEqual([out.v1, out.v2, out.v3]);
    }
  });

  it('webhook: 3 first, then one unseen at a time, then all done', () => {
    const id = 'c1';
    const sent: string[] = [];
    const first = nextTestimonialVideos(id, sent);
    expect(first.now).toHaveLength(3);
    expect(first.left).toBe(4);
    sent.push(...first.now.map((v) => `⭐ ${v.name}`));
    const seen = new Set(first.now.map((v) => v.name));
    let left = first.left;
    while (left > 0) {
      const n = nextTestimonialVideos(id, sent);
      expect(n.now).toHaveLength(1);
      expect(seen.has(n.now[0].name)).toBe(false);
      seen.add(n.now[0].name);
      sent.push(`⭐ ${n.now[0].name}`);
      expect(n.left).toBe(left - 1);
      left = n.left;
    }
    expect(seen.size).toBe(7);
    expect(nextTestimonialVideos(id, sent)).toMatchObject({ now: [], left: 0 });
  });

  it('a lead who got videos from the journey only gets new ones', () => {
    const first3 = testimonialOrder('c2').slice(0, 3).map((v) => `⭐ ${v.name}`);
    const n = nextTestimonialVideos('c2', first3);
    expect(n.now).toHaveLength(1);
    expect(first3).not.toContain(`⭐ ${n.now[0].name}`);
  });
});

describe('waitForDelivery', () => {
  /** A db whose `messages` query returns the next item of `rounds` per poll. */
  const fakeDb = (rounds: Array<{ status: string }[] | Error>) => {
    let i = 0;
    const query = {
      select: () => query,
      in: () => query,
      then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => {
        const r = rounds[Math.min(i++, rounds.length - 1)];
        return (r instanceof Error ? Promise.reject(r) : Promise.resolve({ data: r })).then(ok, bad);
      },
    };
    return { db: { from: () => query } as unknown as SupabaseClient, polls: () => i };
  };
  const sleep = async () => {};

  it('returns at once when there is nothing to wait for', async () => {
    const { db, polls } = fakeDb([[]]);
    expect(await waitForDelivery(db, [], { sleep })).toBe(true);
    expect(polls()).toBe(0);
  });

  it('waits until every video is delivered', async () => {
    const { db, polls } = fakeDb([[], [{ status: 'delivered' }], [{ status: 'delivered' }, { status: 'read' }]]);
    expect(await waitForDelivery(db, ['w1', 'w2'], { sleep })).toBe(true);
    expect(polls()).toBe(3);
  });

  it('gives up after the timeout instead of blocking the reply', async () => {
    const { db, polls } = fakeDb([[]]);
    expect(await waitForDelivery(db, ['w1'], { sleep, timeoutMs: 6_000, everyMs: 2_000 })).toBe(false);
    expect(polls()).toBe(4); // 0s, 2s, 4s, 6s
  });

  it('never throws when the database errors', async () => {
    const { db } = fakeDb([new Error('down'), [{ status: 'failed' }]]);
    expect(await waitForDelivery(db, ['w1'], { sleep })).toBe(true);
  });
});

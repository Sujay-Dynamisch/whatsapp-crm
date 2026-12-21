import { describe, expect, it } from 'vitest';

import { isTestimonialRequest, testimonialsMessage } from './testimonials';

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

describe('testimonialsMessage', () => {
  it('adds the disclaimer once', () => {
    expect(testimonialsMessage('Stories').endsWith('_Results may vary from person to person._')).toBe(true);
    const withIt = 'Stories\n\n_Results may vary from person to person._';
    expect(testimonialsMessage(withIt)).toBe(withIt);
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
});

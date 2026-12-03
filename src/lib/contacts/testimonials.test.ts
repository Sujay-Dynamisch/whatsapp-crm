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

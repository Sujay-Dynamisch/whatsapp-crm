import { describe, expect, it } from 'vitest';

import { computeFunnel, normalizeButton } from './funnel';

const tags = (m: Record<string, string[]>) => new Map(Object.entries(m).map(([k, v]) => [k, new Set(v)]));

describe('computeFunnel', () => {
  it('counts people per step, only from the cohort', () => {
    const f = computeFunnel({
      cohort: ['a', 'b', 'c', 'd'],
      confirmations: [
        { contact_id: 'a', status: 'read' },
        { contact_id: 'b', status: 'delivered' },
        { contact_id: 'c', status: 'failed' },
        { contact_id: 'd', status: 'sent' },
        { contact_id: 'zz', status: 'read' }, // not in the cohort
      ],
      replied: new Set(['a', 'b', 'zz']),
      clicks: [
        { contact_id: 'a', button: 'Ready to Join' },
        { contact_id: 'a', button: 'Ready to Join' },
        { contact_id: 'b', button: 'Couldn’t attend' },
        { contact_id: 'a', button: "Couldn't  attend" },
        { contact_id: 'zz', button: 'Ready to Join' },
      ],
      tags: tags({ a: ['payment_link_sent', 'paid'], b: ['payment_link_sent', 'payment_screenshot'], d: ['unsubscribe'] }),
      converted: new Set(['c']),
    });
    expect(f).toEqual({
      registered: 4,
      confirmationSent: 3,
      confirmationDelivered: 2,
      confirmationRead: 1,
      replied: 2,
      neverReplied: 2,
      buttons: [
        { button: 'Couldn’t attend'.replace('’', "'"), people: 2, taps: 2 },
        { button: 'Ready to Join', people: 1, taps: 2 },
      ],
      tappedAnyButton: 2,
      paymentLinkSent: 2,
      paymentScreenshot: 1,
      paid: 2, // a (tag) + c (recorded payment)
      notPaid: 2,
      optedOut: 1,
    });
  });

  it('empty range → all zero', () => {
    const f = computeFunnel({ cohort: [], confirmations: [], replied: new Set(), clicks: [], tags: new Map(), converted: new Set() });
    expect(f.registered).toBe(0);
    expect(f.notPaid).toBe(0);
    expect(f.buttons).toEqual([]);
  });

  it('normalizeButton merges apostrophe / spacing variants', () => {
    expect(normalizeButton('  Couldn’t   attend ')).toBe("Couldn't attend");
    expect(normalizeButton(null)).toBe('');
  });
});

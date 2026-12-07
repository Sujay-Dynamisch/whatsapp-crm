import { describe, expect, it } from 'vitest';

import { summarizePricing } from './pricing-analytics';

// Meta daily buckets start at IST midnight (18:30 UTC the day before).
const DEC7 = Date.parse('2026-12-06T18:30:00Z') / 1000;
const DEC6 = DEC7 - 86400;

describe('summarizePricing', () => {
  it('totals, per category and per IST day; free service messages counted as free', () => {
    const s = summarizePricing(
      [
        { start: DEC7, end: DEC7 + 86400, pricing_category: 'UTILITY', pricing_type: 'REGULAR', volume: 1346, cost: 154.79 },
        { start: DEC7, end: DEC7 + 86400, pricing_category: 'MARKETING', pricing_type: 'REGULAR', volume: 91, cost: 78.5421 },
        { start: DEC7, end: DEC7 + 86400, pricing_category: 'SERVICE', pricing_type: 'FREE_CUSTOMER_SERVICE', volume: 116, cost: 0 },
        { start: DEC6, end: DEC7, pricing_category: 'MARKETING_LITE', pricing_type: 'REGULAR', volume: 10, cost: 8.6 },
      ],
      -330
    );
    expect(s.total).toEqual({ messages: 1563, cost: 241.93, free: 116 });
    expect(s.byCategory.MARKETING).toEqual({ messages: 101, cost: 87.14, free: 0 });
    expect(s.byCategory.SERVICE).toEqual({ messages: 116, cost: 0, free: 116 });
    expect(s.daily.map((d) => [d.date, d.total.cost])).toEqual([
      ['2026-12-07', 233.33],
      ['2026-12-06', 8.6],
    ]);
  });

  it('no data → zeros, no days', () => {
    const s = summarizePricing([], -330);
    expect(s.total).toEqual({ messages: 0, cost: 0, free: 0 });
    expect(s.daily).toEqual([]);
  });
});

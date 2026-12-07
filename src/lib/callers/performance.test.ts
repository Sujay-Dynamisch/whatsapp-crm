import { describe, expect, it } from 'vitest';

import { computePerformance, type PerfEvent, type PerfRequest } from './performance';

const IST = -330;
const NOW = Date.parse('2026-12-08T12:00:00Z'); // 5:30 PM IST, 8 Dec

const ev = (actor: string, value: string, at: string, kind = 'status', cb = 'cb-' + Math.random()): PerfEvent => ({
  callback_id: cb,
  kind,
  value,
  actor_id: actor,
  created_at: at,
});
const req = (id: string, caller: string | null, over: Partial<PerfRequest> = {}): PerfRequest => ({
  id,
  assigned_caller_id: caller,
  status: 'new',
  priority: 'normal',
  requested_at: '2026-12-08T10:00:00Z',
  scheduled_for: null,
  ...over,
});

describe('computePerformance', () => {
  it('counts calls (called + no answer), reached, no answer, done, notes, links per caller and per IST day', () => {
    const r = computePerformance({
      callerIds: ['mohit', 'suman'],
      events: [
        ev('mohit', 'called', '2026-12-08T05:00:00Z', 'status', 'A'),
        ev('mohit', 'no_answer', '2026-12-08T06:00:00Z', 'status', 'A'), // same person again
        ev('mohit', 'no_answer', '2026-12-07T19:00:00Z', 'status', 'B'), // 8 Dec 00:30 IST
        ev('mohit', 'no_answer', '2026-12-07T10:00:00Z', 'status', 'C'), // 7 Dec IST
        ev('mohit', 'done', '2026-12-08T07:00:00Z'),
        ev('mohit', '', '2026-12-08T07:00:00Z', 'note'),
        ev('mohit', 'text', '2026-12-08T07:10:00Z', 'payment_link'),
        ev('vijay', 'called', '2026-12-08T08:00:00Z'), // an admin calling shows too
      ],
      received: [],
      firstCallAt: new Map(),
      open: [],
      conversions: [{ caller_id: 'suman', converted_at: '2026-12-08T09:00:00Z' }],
      tz: IST,
      now: NOW,
    });
    const mohit = r.callers.find((c) => c.callerId === 'mohit')!;
    expect(mohit.totals).toMatchObject({ calls: 4, reached: 1, noAnswer: 3, completed: 1, notes: 1, links: 1, people: 3 });
    expect(mohit.daily.map((d) => [d.date, d.calls, d.people])).toEqual([
      ['2026-12-08', 3, 2],
      ['2026-12-07', 1, 1],
    ]);
    expect(r.callers.find((c) => c.callerId === 'suman')!.totals.paid).toBe(1);
    expect(r.callers.map((c) => c.callerId)).toContain('vijay');
    expect(r.team.calls).toBe(5);
    expect(r.callers[0].callerId).toBe('mohit'); // most calls first
  });

  it('open now: not called, priority, waiting 2h+, call due — per caller and team', () => {
    const r = computePerformance({
      callerIds: ['mohit'],
      events: [],
      received: [],
      firstCallAt: new Map(),
      open: [
        req('1', 'mohit', { priority: 'high' }), // new, 2h old exactly → not over
        req('2', 'mohit', { requested_at: '2026-12-08T08:00:00Z' }), // 4h → waiting 2h+
        req('3', 'mohit', { status: 'called', scheduled_for: '2026-12-08T11:00:00Z' }), // call due
        req('4', null, { priority: 'high' }),
      ],
      conversions: [],
      tz: IST,
      now: NOW,
    });
    expect(r.callers[0].open).toEqual({ open: 3, notCalled: 2, priority: 1, waiting2h: 1, callDue: 1 });
    expect(r.teamOpen).toEqual({ open: 4, notCalled: 3, priority: 2, waiting2h: 1, callDue: 1 });
  });

  it('received in range and median time to first call', () => {
    const r = computePerformance({
      callerIds: ['mohit'],
      events: [],
      received: [req('a', 'mohit'), req('b', 'mohit'), req('c', 'mohit')],
      firstCallAt: new Map([
        ['a', '2026-12-08T10:10:00Z'],
        ['b', '2026-12-08T11:00:00Z'],
      ]),
      open: [],
      conversions: [],
      tz: IST,
      now: NOW,
    });
    expect(r.callers[0].totals.received).toBe(3);
    expect(r.callers[0].firstCallMedianMin).toBe(35); // median of 10 and 60
  });
});

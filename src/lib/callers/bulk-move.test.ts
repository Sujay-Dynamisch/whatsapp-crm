import { describe, expect, it } from 'vitest';

import { MoveInputError, isFiltered, parseMoveRequest, planTargets } from './bulk-move';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';

describe('parseMoveRequest', () => {
  it('still accepts the original { from, to } body = move every open lead', () => {
    const r = parseMoveRequest({ from: A, to: 'round_robin' });
    expect(r.from).toEqual([A]);
    expect(r.to).toEqual({ kind: 'round_robin' });
    expect(isFiltered(r)).toBe(false);
    expect(r.excludeClosed).toBe(true);
    expect(r.notify).toBe(true);
  });

  it('reads every filter and option', () => {
    const r = parseMoveRequest({
      from: [A, 'unassigned'],
      to: [B, C],
      statuses: ['no_answer', 'called', 'bogus'],
      priority: 'high',
      dateField: 'handled',
      dateFrom: '2026-12-01T00:00:00.000Z',
      dateTo: '2026-12-23T00:00:00.000Z',
      minNoAnswer: '2',
      excludeClosed: false,
      limit: 50,
      order: 'newest',
      markPriority: true,
      resetToNew: true,
      notify: false,
    });
    expect(r).toMatchObject({
      from: [A, null],
      to: { kind: 'chosen', ids: [B, C] },
      statuses: ['no_answer', 'called'],
      priority: 'high',
      dateField: 'handled',
      minNoAnswer: 2,
      excludeClosed: false,
      limit: 50,
      order: 'newest',
      markPriority: true,
      resetToNew: true,
      notify: false,
    });
    expect(isFiltered(r)).toBe(true);
  });

  it('caps the limit at 2,000', () => {
    expect(parseMoveRequest({ from: A, to: B, limit: 99999 }).limit).toBe(2000);
  });

  it.each([
    [{ to: B }, 'Choose whose leads to move'],
    [{ from: 'x', to: B }, 'Choose whose leads to move'],
    [{ from: A }, 'Choose where to move them'],
    [{ from: A, to: [] }, 'Choose at least one caller'],
    [{ from: A, to: B, dateFrom: 'nope' }, 'Pick valid dates'],
    [{ from: A, to: B, dateFrom: '2026-12-10', dateTo: '2026-12-01' }, 'before the end date'],
  ])('rejects %j', (body, msg) => {
    expect(() => parseMoveRequest(body as Record<string, unknown>)).toThrow(MoveInputError);
    expect(() => parseMoveRequest(body as Record<string, unknown>)).toThrow(msg);
  });
});

describe('planTargets', () => {
  it('shares leads in turn across the targets', () => {
    const plan = planTargets(['l1', 'l2', 'l3', 'l4', 'l5'], [B, C]);
    expect([...plan.values()]).toEqual([B, C, B, C, B]);
  });
});

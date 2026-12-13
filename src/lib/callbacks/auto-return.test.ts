import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

vi.mock('@/lib/features-server', () => ({ accountHasFeature: async () => true }));

import { autoReturnMap } from './followups';

type Row = Record<string, unknown>;

function fakeDb(tables: Record<string, Row[]>) {
  const calls: string[] = [];
  const db = {
    from(table: string) {
      calls.push(table);
      const preds: ((r: Row) => boolean)[] = [];
      const b: Record<string, unknown> = {
        select: () => b,
        eq: (c: string, v: unknown) => (preds.push((r) => r[c] === v), b),
        in: (c: string, vs: unknown[]) => (preds.push((r) => vs.includes(r[c])), b),
        then: (res: (v: unknown) => unknown) => Promise.resolve({ data: (tables[table] ?? []).filter((r) => preds.every((p) => p(r))), error: null }).then(res),
      };
      return b;
    },
  } as unknown as SupabaseClient;
  return { db, calls };
}

const journey = (id: string, auto: boolean | undefined) => ({
  id,
  account_id: 'a',
  status: 'active',
  graph: { nodes: [{ id: 't', type: 'trigger', config: { callback_return_node: 'x', ...(auto === undefined ? {} : { callback_auto_return: auto }) } }] },
});

describe('autoReturnMap', () => {
  it('matches the per-lead rule: latest run decides, no run = on', async () => {
    const { db, calls } = fakeDb({
      journeys: [journey('off', false), journey('on', undefined)],
      journey_enrollments: [
        { contact_id: 'c1', journey_id: 'on', entered_at: '2026-12-01T00:00:00Z' },
        { contact_id: 'c1', journey_id: 'off', entered_at: '2026-12-05T00:00:00Z' }, // latest → off
        { contact_id: 'c2', journey_id: 'on', entered_at: '2026-12-06T00:00:00Z' },
      ],
    });
    const m = await autoReturnMap(db, [
      { account_id: 'a', contact_id: 'c1' },
      { account_id: 'a', contact_id: 'c2' },
      { account_id: 'a', contact_id: 'c3' },
      { account_id: 'a', contact_id: 'c1' },
    ]);
    expect(Object.fromEntries(m)).toEqual({ 'a|c1': false, 'a|c2': true, 'a|c3': true });
    expect(calls).toEqual(['journeys', 'journey_enrollments']); // once per account, not per lead
  });

  it('all journeys return automatically → on without looking up runs', async () => {
    const { db, calls } = fakeDb({ journeys: [journey('on', true)] });
    const m = await autoReturnMap(db, [{ account_id: 'a', contact_id: 'c1' }]);
    expect(m.get('a|c1')).toBe(true);
    expect(calls).toEqual(['journeys']);
  });
});

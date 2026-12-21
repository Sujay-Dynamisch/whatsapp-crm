import { describe, expect, it, vi } from 'vitest';

// The fallback count (used when the journey_people_stats RPC fails) — same
// rules as migration 119: where the person is now, not where they once ended.
const runs = [
  // finished once, then re-entered
  { contact_id: 'restarted', status: 'waiting', entered_at: '2026-12-20T00:00:00Z' },
  { contact_id: 'restarted', status: 'completed', entered_at: '2026-12-01T00:00:00Z' },
  // finished once, the new run failed
  { contact_id: 'stopped', status: 'completed', entered_at: '2026-12-01T00:00:00Z' },
  { contact_id: 'stopped', status: 'failed', entered_at: '2026-12-18T00:00:00Z' },
  // failed once, later finished
  { contact_id: 'recovered', status: 'failed', entered_at: '2026-12-01T00:00:00Z' },
  { contact_id: 'recovered', status: 'completed', entered_at: '2026-12-18T00:00:00Z' },
  { contact_id: 'done', status: 'completed', entered_at: '2026-12-01T00:00:00Z' },
  { contact_id: 'optout', status: 'exited', entered_at: '2026-12-01T00:00:00Z' },
];

vi.mock('@/lib/auth/account', () => ({
  getCurrentAccount: async () => ({
    accountId: 'acct',
    supabase: {
      rpc: async () => ({ data: null, error: { message: 'missing' } }),
      from: (table: string) => {
        const b = {
          select: () => b,
          eq: () => b,
          order: () => b,
          range: async () => ({ data: runs, error: null }),
          then: (r: (v: unknown) => unknown) =>
            Promise.resolve({ data: table === 'journeys' ? [{ id: 'j1', name: 'J' }] : [], error: null }).then(r),
        };
        return b;
      },
    },
  }),
  requireRole: vi.fn(),
  toErrorResponse: (e: Error) => {
    throw e;
  },
}));

describe('journey card numbers', () => {
  it('count each person by where they are now', async () => {
    const { GET } = await import('./route');
    const { journeys } = await (await GET()).json();
    expect(journeys[0].stats).toEqual({ total: 5, in_progress: 1, failed: 1, completed: 2 });
  });
});

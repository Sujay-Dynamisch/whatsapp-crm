import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  authError: null as Error | null,
  rpcArgs: null as Record<string, string> | null,
  rpcError: null as { message: string } | null,
  recentFilters: {} as Record<string, unknown>,
  rows: [] as Record<string, unknown>[],
}));

vi.mock('@/lib/auth/account', async () => {
  const { NextResponse } = await import('next/server');
  return {
    getCurrentAccount: async () => {
      if (state.authError) throw state.authError;
      return {
        accountId: 'acct-1',
        supabase: {
          rpc: async (_fn: string, args: Record<string, string>) => {
            state.rpcArgs = args;
            return state.rpcError
              ? { data: null, error: state.rpcError }
              : { data: { totals: { clicks: 3 } }, error: null };
          },
          from: () => {
            const b = {
              select: () => b,
              eq: (c: string, v: unknown) => ((state.recentFilters[c] = v), b),
              gte: (c: string, v: unknown) => ((state.recentFilters[`${c}>=`] = v), b),
              lt: (c: string, v: unknown) => ((state.recentFilters[`${c}<`] = v), b),
              order: () => b,
              limit: () => b,
              then: (r: (v: unknown) => unknown) =>
                Promise.resolve({ data: state.rows, error: null }).then(r),
            };
            return b;
          },
        },
      };
    },
    toErrorResponse: (err: Error) => NextResponse.json({ error: err.message }, { status: 401 }),
  };
});

const { GET } = await import('./route');
const get = (qs = '') => GET(new Request(`https://app.test/api/button-clicks${qs}`));

beforeEach(() => {
  state.authError = null;
  state.rpcArgs = null;
  state.rpcError = null;
  state.recentFilters = {};
  state.rows = [{ id: 'click-1', clicked_at: '2026-12-01T10:00:00Z', button_text: 'Ready to Join', contact_id: 'c1' }];
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('GET /api/button-clicks', () => {
  it('returns the summary and recent clicks for the caller’s account', async () => {
    const res = await get('?days=7');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      days: 7,
      summary: { totals: { clicks: 3 } },
      recent: state.rows,
      daily: [{ date: '2026-12-01', button: 'Ready to Join', clicks: 1, people: 1 }],
      dailyTruncated: false,
    });
    expect(state.recentFilters.account_id).toBe('acct-1');
    const from = new Date(state.rpcArgs!.p_from).getTime();
    const to = new Date(state.rpcArgs!.p_to).getTime();
    expect(Math.round((to - from) / 86_400_000)).toBe(7);
  });

  it('supports the today filter with local day boundary or custom from', async () => {
    const customFrom = '2026-10-18T00:00:00.000Z';
    const res = await get(`?days=today&from=${encodeURIComponent(customFrom)}`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.days).toBe('today');
    expect(state.rpcArgs!.p_from).toBe(customFrom);
    expect(state.recentFilters['clicked_at>=']).toBe(customFrom);

    // Without explicit from, falls back to start of current day
    const res2 = await get('?days=today');
    expect(res2.status).toBe(200);
    expect((await res2.json()).days).toBe('today');
    const fromTime = new Date(state.rpcArgs!.p_from);
    expect(fromTime.getHours()).toBe(0);
    expect(fromTime.getMinutes()).toBe(0);
    expect(fromTime.getSeconds()).toBe(0);

    // days=0 is also supported as alias for today
    const res3 = await get('?days=0');
    expect(res3.status).toBe(200);
    expect((await res3.json()).days).toBe(0);
  });

  it('custom range: both ends used; invalid or over a year → 400', async () => {
    const res = await get('?days=custom&from=2026-11-01T00:00:00.000Z&to=2026-11-08T00:00:00.000Z');
    expect(res.status).toBe(200);
    expect((await res.json()).days).toBe('custom');
    expect(state.rpcArgs).toEqual({ p_from: '2026-11-01T00:00:00.000Z', p_to: '2026-11-08T00:00:00.000Z' });
    expect(state.recentFilters['clicked_at<']).toBe('2026-11-08T00:00:00.000Z');
    expect((await get('?days=custom&from=nope&to=2026-11-08T00:00:00.000Z')).status).toBe(400);
    expect((await get('?days=custom&from=2026-11-08T00:00:00.000Z&to=2026-11-01T00:00:00.000Z')).status).toBe(400);
    expect((await get('?days=custom&from=2024-01-01T00:00:00.000Z&to=2026-01-01T00:00:00.000Z')).status).toBe(400);
  });

  it('daily log: per local day and button; apostrophe variants merged; people counted once', async () => {
    state.rows = [
      { clicked_at: '2026-12-01T19:00:00Z', button_text: 'Couldn’t attend', contact_id: 'c1' }, // 2 Dec 00:30 IST
      { clicked_at: '2026-12-01T20:00:00Z', button_text: "Couldn't attend", contact_id: 'c1' },
      { clicked_at: '2026-12-01T10:00:00Z', button_text: "Couldn't attend", contact_id: 'c2' }, // 1 Dec IST
    ];
    const data = await (await get('?days=7&tz=-330')).json();
    expect(data.daily).toEqual([
      { date: '2026-12-02', button: "Couldn't attend", clicks: 2, people: 1 },
      { date: '2026-12-01', button: "Couldn't attend", clicks: 1, people: 1 },
    ]);
  });

  it('falls back to 30 days for unsupported ranges', async () => {
    expect((await (await get('?days=5000')).json()).days).toBe(30);
    expect((await (await get()).json()).days).toBe(30);
  });

  it('filters recent clicks by broadcast and validates the id', async () => {
    const id = '3f1c2b9e-7a44-4d0e-9a51-2c6b8d0e1f23';
    await get(`?broadcast_id=${id}`);
    expect(state.recentFilters.broadcast_id).toBe(id);
    expect((await get('?broadcast_id=nope')).status).toBe(400);
  });

  it('500s without leaking database errors', async () => {
    state.rpcError = { message: 'relation button_clicks does not exist' };
    const res = await get();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe('Failed to load button clicks');
  });

  it('maps auth failures through toErrorResponse', async () => {
    state.authError = new Error('Unauthorized');
    expect((await get()).status).toBe(401);
  });
});

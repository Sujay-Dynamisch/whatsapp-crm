import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ source: null as { source_url: string } | null, filters: [] as unknown[][] }));
vi.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdmin: () => ({
    from: () => {
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.eq = (...a: unknown[]) => (state.filters.push(a), b);
      b.maybeSingle = async () => ({ data: state.source, error: null });
      return b;
    },
  }),
}));

import { POST } from './route';

const ACCOUNT = 'aaaaaaaa-3416-44c9-84dd-b3b859d4d021';
const call = (body: unknown, secret: string | null = 'shh') =>
  POST(
    new Request('https://app.example/api/internal/lead-feed', {
      method: 'POST',
      headers: secret === null ? {} : { 'x-broadcast-scheduler-secret': secret },
      body: JSON.stringify(body),
    })
  );

describe('POST /api/internal/lead-feed', () => {
  let site: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.stubEnv('BROADCAST_SCHEDULER_SECRET', 'shh');
    state.source = { source_url: 'https://src.example/regs' };
    state.filters = [];
    site = vi.fn(async () => new Response(JSON.stringify({ data: [{ _id: 'r1' }], totalPages: 1 })));
    vi.stubGlobal('fetch', site);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('nothing without the secret', async () => {
    expect((await call({ account_id: ACCOUNT, page: 1 }, null)).status).toBe(401);
    expect((await call({ account_id: ACCOUNT, page: 1 }, 'bad')).status).toBe(401);
    vi.stubEnv('BROADCAST_SCHEDULER_SECRET', '');
    expect((await call({ account_id: ACCOUNT, page: 1 }, '')).status).toBe(503);
    expect(site).not.toHaveBeenCalled();
  });

  it("reads the account's own saved source, never a URL from the caller", async () => {
    const res = await call({ account_id: ACCOUNT, page: 2, source_url: 'https://evil.example' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [{ _id: 'r1' }], totalPages: 1 });
    expect(String(site.mock.calls[0][0])).toBe('https://src.example/regs?page=2&limit=50');
    expect(state.filters).toEqual([['account_id', ACCOUNT], ['enabled', true]]);
  });

  it('bad input, no source, website down', async () => {
    expect((await call({ account_id: 'x', page: 1 })).status).toBe(400);
    expect((await call({ account_id: ACCOUNT, page: 99 })).status).toBe(400);
    site.mockRejectedValueOnce(new TypeError('fetch failed'));
    expect((await call({ account_id: ACCOUNT, page: 1 })).status).toBe(502);
    state.source = null;
    expect((await call({ account_id: ACCOUNT, page: 1 })).status).toBe(404);
  });
});

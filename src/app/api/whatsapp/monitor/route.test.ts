import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';

const s = vi.hoisted(() => ({
  role: 'admin',
  row: null as Record<string, unknown> | null,
  calls: [] as unknown[],
  after: [] as (() => unknown)[],
}));

vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: (fn: () => unknown) => s.after.push(fn) }));
vi.mock('@/lib/auth/account', () => ({
  requireRole: async () => {
    if (s.role !== 'admin') throw new Error('forbidden');
    return { accountId: 'a1', userId: 'u1' };
  },
  toErrorResponse: () => NextResponse.json({ error: 'forbidden' }, { status: 403 }),
}));
vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => ({ from: () => ({ select: () => ({ eq: (_c: string, v: string) => ({ maybeSingle: async () => (s.calls.push(['read', v]), { data: s.row, error: null }) }) }) }) }),
}));
vi.mock('@/lib/whatsapp/monitor', () => ({
  setBalance: async (_d: unknown, a: string, u: string, args: unknown) => void s.calls.push(['set', a, u, args]),
  stopBalance: async (_d: unknown, a: string) => void s.calls.push(['stop', a]),
  checkToken: async (_d: unknown, a: string) => void s.calls.push(['token', a]),
  checkBill: async () => Promise.reject(new Error('Meta slow')),
  monitorAccount: async () => [],
  monitorView: (r: unknown) => ({ row: r }),
}));

import { GET, POST } from './route';

const post = (body: unknown) => POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }));

beforeEach(() => {
  s.role = 'admin';
  s.row = null;
  s.calls = [];
  s.after = [];
});

describe('/api/whatsapp/monitor', () => {
  it('owners/admins only', async () => {
    s.role = 'agent';
    expect((await GET()).status).toBe(403);
    expect((await post({ action: 'mark_paid' })).status).toBe(403);
    expect(s.calls).toEqual([]);
  });

  it('GET re-checks in the background only when the last check is old', async () => {
    s.row = { token_checked_at: new Date().toISOString() };
    await GET();
    expect(s.after).toHaveLength(0);
    s.row = { token_checked_at: new Date(Date.now() - 11 * 60_000).toISOString() };
    expect((await GET()).status).toBe(200);
    expect(s.after).toHaveLength(1);
  });

  it('mark as paid → 0, saved even when Meta is slow', async () => {
    expect((await post({ action: 'mark_paid' })).status).toBe(200);
    expect(s.calls[0]).toEqual(['set', 'a1', 'u1', { balance: 0 }]);
  });

  it('set balance: typed numbers accepted, bad ones refused', async () => {
    expect((await post({ action: 'set_balance', balance: '855', limit: '2000' })).status).toBe(200);
    expect(s.calls[0]).toEqual(['set', 'a1', 'u1', { balance: 855, limit: 2000 }]);
    s.calls = [];
    for (const b of [{ balance: '', limit: 2000 }, { balance: -1, limit: 2000 }, { balance: 'x', limit: 2000 }, { balance: 10, limit: 0 }, {}]) {
      expect((await post({ action: 'set_balance', ...b })).status).toBe(400);
    }
    expect((await post({ action: 'nope' })).status).toBe(400);
    expect(s.calls).toEqual([]);
  });
});

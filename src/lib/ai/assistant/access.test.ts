import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/ai/admin-client', () => ({ supabaseAdmin: vi.fn() }));
vi.mock('@/lib/auth/account', () => ({ getCurrentAccount: vi.fn(), ForbiddenError: class extends Error {} }));

import { isCallerPlaygroundPath } from '@/lib/auth/permissions';
import { istDay } from './access';
import { runTool, ToolInputError } from './tools';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

// Minimal chainable Supabase stand-in: every query resolves to `rows[table]`.
function fakeDb(rows: Record<string, unknown[]>) {
  return {
    from(table: string) {
      const q: Record<string, unknown> = {};
      const chain = () => q;
      for (const m of ['select', 'eq', 'neq', 'in', 'is', 'not', 'gte', 'lt', 'or', 'order', 'range', 'limit']) q[m] = chain;
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows[table] ?? [], error: null, count: 0 }).then(ok);
      return q;
    },
  } as never;
}

describe('caller playground access', () => {
  it('opens only the Playground page and its APIs', () => {
    expect(isCallerPlaygroundPath('/agents')).toBe(true);
    expect(isCallerPlaygroundPath('/api/ai/assistant')).toBe(true);
    expect(isCallerPlaygroundPath('/api/ai/playground')).toBe(true);
    expect(isCallerPlaygroundPath('/api/ai/playground/upload')).toBe(true);
    expect(isCallerPlaygroundPath('/api/ai/config')).toBe(false);
    expect(isCallerPlaygroundPath('/api/ai/knowledge')).toBe(false);
    expect(isCallerPlaygroundPath('/agents/setup')).toBe(false);
  });

  it('the daily limit resets at midnight India time', () => {
    expect(istDay(Date.parse('2026-12-23T18:29:00Z'))).toBe('2026-12-23');
    expect(istDay(Date.parse('2026-12-23T18:31:00Z'))).toBe('2026-12-24');
  });
});

describe('a caller only sees their own data', () => {
  const db = fakeDb({
    profiles: [
      { user_id: ME, full_name: 'Shreyas' },
      { user_id: OTHER, full_name: 'Purvi' },
    ],
    callers: [{ user_id: ME, status: 'active', lead_eligible: true }, { user_id: OTHER, status: 'active', lead_eligible: true }],
  });
  const ctx = { db, accountId: 'acc', tzOffsetMin: -330, callerId: ME };

  it("refuses another caller's leads and payments", async () => {
    await expect(runTool(ctx, { tool: 'leads', args: { caller: 'Purvi' } })).rejects.toThrow('only see your own leads');
    await expect(runTool(ctx, { tool: 'leads', args: { caller: 'unassigned' } })).rejects.toThrow(ToolInputError);
    await expect(runTool(ctx, { tool: 'payments', args: { caller: 'Purvi' } })).rejects.toThrow('only see your own leads');
  });

  it('no broadcasts', async () => {
    await expect(runTool(ctx, { tool: 'broadcasts' })).rejects.toThrow('only for admins');
  });

  it('the callers table shows only their own row', async () => {
    const r = await runTool(ctx, { tool: 'callers' });
    expect(r.table?.rows.map((x) => x.caller)).toEqual(['Shreyas']);
  });

  it('admins still see everyone', async () => {
    const r = await runTool({ ...ctx, callerId: undefined }, { tool: 'callers' });
    expect(r.table?.rows.map((x) => x.caller)).toEqual(['Shreyas', 'Purvi']);
  });
});

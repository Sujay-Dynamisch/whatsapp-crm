import { beforeEach, describe, expect, it, vi } from 'vitest';

// Callers have full control of their own leads in Payments, and no more.
const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const MINE = '33333333-3333-4333-8333-333333333333';
const THEIRS = '44444444-4444-4444-8444-444444444444';
const FREE = '55555555-5555-4555-8555-555555555555';

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let who: { role: string; scoped: boolean; level: number };

/** rls: hides other callers' contacts, like migration 086. */
function db(rls: boolean) {
  return {
    rpc: async (fn: string) => ({ data: fn === 'my_caller_restricted' ? who.scoped : who.level, error: null }),
    from(table: string) {
      const preds: ((r: Row) => boolean)[] = [];
      if (rls && who.scoped && table === 'contacts') preds.push((r) => r.assigned_caller_id === ME);
      let act: { kind: 'insert' | 'update' | 'delete'; v?: Row } | null = null;
      let one = false;
      const b: Record<string, unknown> = {};
      const f = (p: (r: Row) => boolean) => (preds.push(p), b);
      b.select = b.order = b.limit = b.range = () => b;
      b.eq = (c: string, v: unknown) => f((r) => r[c] === undefined || r[c] === v);
      b.neq = (c: string, v: unknown) => f((r) => r[c] !== v);
      b.is = (c: string, v: unknown) => f((r) => (r[c] ?? null) === v);
      b.in = (c: string, v: unknown[]) => f((r) => v.includes(r[c]));
      b.ilike = () => b;
      b.maybeSingle = b.single = () => ((one = true), b);
      b.insert = (v: Row) => ((act = { kind: 'insert', v }), b);
      b.upsert = b.insert;
      b.update = (v: Row) => ((act = { kind: 'update', v }), b);
      b.delete = () => ((act = { kind: 'delete' }), b);
      b.then = (ok: (v: unknown) => unknown) => {
        const all = (tables[table] ??= []);
        let rows = all.filter((r) => preds.every((p) => p(r)));
        if (act?.kind === 'insert') all.push((rows = [{ id: '66666666-6666-4666-8666-666666666666', ...act.v }])[0]);
        if (act?.kind === 'update') rows.forEach((r) => Object.assign(r, act!.v));
        if (act?.kind === 'delete') tables[table] = all.filter((r) => !rows.includes(r));
        return Promise.resolve({ data: one ? (rows[0] ?? null) : rows, error: null }).then(ok);
      };
      return b;
    },
  };
}

vi.mock('@/lib/auth/account', () => {
  class ForbiddenError extends Error {}
  const ctx = async () => ({ supabase: db(true), accountId: 'a', userId: ME, role: who.role });
  return {
    ForbiddenError,
    getCurrentAccount: ctx,
    requireRole: async (min: string) => {
      if (min === 'admin' && who.role !== 'admin') throw new ForbiddenError();
      return ctx();
    },
    toErrorResponse: (e: Error) => new Response(JSON.stringify({ error: e.message }), { status: e instanceof ForbiddenError ? 403 : 500 }),
  };
});
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => db(false) }));

import { DELETE as removeCard } from './[contactId]/card/route';
import { POST as addLead } from './leads/route';
import { GET as trash } from '../trash/route';
import { DELETE as purge, POST as restore } from '../trash/[id]/route';

const post = (body: Row) => addLead(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }));
const card = (contactId: string) => removeCard(new Request('http://x'), { params: Promise.resolve({ contactId }) });
const price = { total_price: 13600, plan: 'advance' };
const owner = (id: string) => tables.contacts.find((c) => c.id === id)?.assigned_caller_id;

beforeEach(() => {
  who = { role: 'agent', scoped: true, level: 2 };
  tables = {
    payment_tracking: [{ account_id: 'a', pending_tag: 'payment_link_sent', paid_tag: 'paid', closed_tag: 'manually_closed', currency: 'INR' }],
    contacts: [
      { id: MINE, name: 'Mine', phone: '919800000001', phone_normalized: '919800000001', assigned_caller_id: ME },
      { id: THEIRS, name: 'Theirs', phone: '919800000002', phone_normalized: '919800000002', assigned_caller_id: OTHER },
      { id: FREE, name: 'Free', phone: '919800000003', phone_normalized: '919800000003', assigned_caller_id: null },
    ],
    callers: [{ user_id: ME, status: 'active' }, { user_id: OTHER, status: 'active' }],
    trash_items: [
      { id: '77777777-7777-4777-8777-777777777777', kind: 'payment', contact_id: MINE, restored_at: null },
      { id: '88888888-8888-4888-8888-888888888888', kind: 'payment', contact_id: THEIRS, restored_at: null },
    ],
  };
});

describe('adding a contact to Payments', () => {
  it("a caller's new contact becomes their own lead, with the payment recorded", async () => {
    const res = await post({ name: 'New', phone: '+91 98000 00009', ...price, amount: 1000, method: 'upi' });
    expect(res.status).toBe(200);
    expect(tables.contacts.at(-1)).toMatchObject({ phone: '919800000009', assigned_caller_id: ME });
    expect(tables.payment_plans).toHaveLength(1);
    expect(tables.payment_installments[0]).toMatchObject({ amount: 1000, created_by: ME });
  });

  it("another caller's lead is refused, by id and by number", async () => {
    expect((await post({ contact_id: THEIRS, ...price })).status).toBe(404);
    expect((await post({ phone: '+919800000002', ...price })).status).toBe(409);
    expect(owner(THEIRS)).toBe(OTHER);
    expect(tables.payment_plans ?? []).toHaveLength(0);
  });

  it('a lead without a caller goes to the caller who adds it', async () => {
    expect((await post({ phone: '+919800000003', ...price })).status).toBe(200);
    expect(owner(FREE)).toBe(ME);
    expect(tables.caller_assignment_history[0]).toMatchObject({ reason: 'ADDED_IN_PAYMENTS', to_caller_id: ME });
  });

  it('a lead already priced is left as it is', async () => {
    tables.payment_plans = [{ contact_id: MINE, total_price: 5000 }];
    const json = await (await post({ contact_id: MINE, ...price, amount: 10 })).json();
    expect(json.existing).toBe(true);
    expect(tables.payment_plans[0].total_price).toBe(5000);
    expect(tables.payment_installments ?? []).toHaveLength(0);
  });

  it('a wrong amount or price writes nothing', async () => {
    expect((await post({ phone: '+919800000009', ...price, amount: -5 })).status).toBe(400);
    expect((await post({ phone: '+919800000009' })).status).toBe(400);
    expect((await post({ phone: '9800000009', ...price })).status).toBe(400);
    expect(tables.contacts).toHaveLength(3);
  });
});

describe('full control, own leads only', () => {
  it('a caller removes the card of their own lead, not of others', async () => {
    expect((await card(MINE))?.status).toBe(200);
    expect((await card(THEIRS))?.status).toBe(404);
  });

  it('not with view-only Payments, and not for other agents', async () => {
    who.level = 1;
    expect((await card(MINE))?.status).toBe(403);
    who = { role: 'agent', scoped: false, level: 2 };
    expect((await card(MINE))?.status).toBe(403);
  });

  it('trash: own payments only, callbacks and delete-forever stay with admins', async () => {
    const json = await (await trash(new Request('http://x/api/trash?kind=payment'))).json();
    expect(json.items.map((i: Row) => i.contact_id)).toEqual([MINE]);
    expect((await trash(new Request('http://x/api/trash?kind=callback'))).status).toBe(403);
    const id = '88888888-8888-4888-8888-888888888888';
    expect((await restore(new Request('http://x'), { params: Promise.resolve({ id }) })).status).toBe(404);
    expect((await purge(new Request('http://x'), { params: Promise.resolve({ id }) })).status).toBe(403);
  });
});

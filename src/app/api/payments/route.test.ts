import { describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;

const tables: Record<string, Row[]> = {
  payment_tracking: [{ account_id: 'a', pending_tag: 'payment_link_sent', paid_tag: 'paid', closed_tag: 'manually_closed', currency: 'INR' }],
  tags: [
    { id: 't-link', name: 'payment_link_sent', account_id: 'a' },
    { id: 't-paid', name: 'paid', account_id: 'a' },
    { id: 't-closed', name: 'manually_closed', account_id: 'a' },
    { id: 't-shot', name: 'payment_screenshot', account_id: 'a' },
  ],
  contact_tags: [
    { contact_id: 'full', tag_id: 't-paid', created_at: '2026-12-10T10:00:00Z' },
    { contact_id: 'part', tag_id: 't-link', created_at: '2026-12-09T10:00:00Z' },
    { contact_id: 'wait', tag_id: 't-link', created_at: '2026-12-08T10:00:00Z' },
    // Receipt, never got the link from the CRM · receipt after the link · receipt already recorded · closed after the receipt.
    { contact_id: 'shotOnly', tag_id: 't-shot', created_at: '2026-12-10T10:00:00Z' },
    { contact_id: 'shotLink', tag_id: 't-link', created_at: '2026-12-08T10:00:00Z' },
    { contact_id: 'shotLink', tag_id: 't-shot', created_at: '2026-12-09T10:00:00Z' },
    { contact_id: 'part', tag_id: 't-shot', created_at: '2026-12-09T10:00:00Z' },
    { contact_id: 'shotClosed', tag_id: 't-shot', created_at: '2026-12-09T10:00:00Z' },
    { contact_id: 'shotClosed', tag_id: 't-closed', created_at: '2026-12-10T10:00:00Z' },
  ],
  payment_records: [{ contact_id: 'full', amount: 13600, method: 'upi', note: null, paid_at: '2026-12-10T10:00:00Z', account_id: 'a' }],
  payment_installments: [
    { contact_id: 'full', amount: 13600, paid_on: '2026-12-10', created_at: '2026-12-10T10:00:00Z', account_id: 'a' },
    { contact_id: 'part', amount: 7000, paid_on: '2026-12-05', created_at: '2026-12-05T10:00:00Z', account_id: 'a' },
    { contact_id: 'ledgerOnly', amount: 1000, paid_on: '2026-12-11', created_at: '2026-12-11T10:00:00Z', account_id: 'a' },
  ],
  payment_plans: [
    { contact_id: 'full', total_price: 13600, plan: 'full' },
    { contact_id: 'part', total_price: 13600, plan: 'advance' },
    { contact_id: 'ledgerOnly', total_price: 13600, plan: 'advance' },
  ],
  contacts: ['full', 'part', 'wait', 'ledgerOnly', 'shotOnly', 'shotLink', 'shotClosed'].map((id) => ({
    id,
    name: id,
    phone: '91' + id,
    account_id: 'a',
    assigned_caller_id: id === 'shotOnly' ? 'c1' : id === 'wait' ? null : 'c2',
  })),
  profiles: [
    { user_id: 'c1', full_name: 'Neha', account_id: 'a' },
    { user_id: 'c2', full_name: 'Purvi', account_id: 'a' },
  ],
  conversations: [{ id: 'cv', contact_id: 'shotOnly' }],
  messages: [
    { conversation_id: 'cv', sender_type: 'customer', content_type: 'image', transcript: 'PAYMENT RECEIPT: ₹1,000 paid to X', created_at: '2026-12-10T10:00:00Z' },
  ],
  journey_enrollments: [],
};

let scoped = false;
let biggestIn = 0;

function fakeDb() {
  return {
    rpc: async () => ({ data: scoped, error: null }),
    from(table: string) {
      const preds: ((r: Row) => boolean)[] = [];
      let lo = 0;
      let hi = Infinity;
      const b: Record<string, unknown> = {
        select: () => b,
        eq: (c: string, v: unknown) => (preds.push((r) => r[c] === undefined || r[c] === v), b),
        ilike: () => b,
        in: (c: string, vs: unknown[]) => ((biggestIn = Math.max(biggestIn, vs.length)), preds.push((r) => vs.includes(r[c])), b),
        order: () => b,
        range: (f: number, t: number) => ((lo = f), (hi = t), b),
        maybeSingle: () => Promise.resolve({ data: (tables[table] ?? []).find((r) => preds.every((p) => p(r))) ?? null, error: null }),
        then: (res: (v: unknown) => unknown) =>
          Promise.resolve({ data: (tables[table] ?? []).filter((r) => preds.every((p) => p(r))).slice(lo, hi + 1), error: null }).then(res),
      };
      return b;
    },
  };
}

vi.mock('@/lib/auth/account', () => ({
  getCurrentAccount: async () => ({ supabase: fakeDb(), accountId: 'a', userId: 'u', role: 'admin' }),
  requireRole: async () => ({ supabase: fakeDb(), accountId: 'a', userId: 'u', role: 'admin' }),
  toErrorResponse: (e: unknown) => {
    throw e;
  },
}));
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => fakeDb() }));

import { GET } from './route';

describe('GET /api/payments — Paid tab', () => {
  it('lists advance / part payers as Paid (part_paid), full payers as Paid, link-only as Pending', async () => {
    const res = await GET(new Request('http://x/api/payments?status=all'));
    const json = (await res.json()) as { leads: { contact_id: string; status: string; part_paid: boolean; received: number }[]; stats: { paid: number; pending: number } };
    const by = Object.fromEntries(json.leads.map((l) => [l.contact_id, l]));
    expect(by.full).toMatchObject({ status: 'paid', part_paid: false });
    expect(by.part).toMatchObject({ status: 'paid', part_paid: true, received: 7000 });
    expect(by.ledgerOnly).toMatchObject({ status: 'paid', part_paid: true, received: 1000 });
    expect(by.wait).toMatchObject({ status: 'pending', part_paid: false });
    expect(json.stats).toMatchObject({ paid: 3, pending: 1 });
  });
});

describe('GET /api/payments — receipts to verify, callers, size', () => {
  type Json = { leads: { contact_id: string; status: string; caller_name: string | null; receipt_text: string | null }[]; stats: Record<string, number>; callers: { id: string }[]; show_callers: boolean };
  const get = async (qs: string) => (await (await GET(new Request(`http://x/api/payments?${qs}`))).json()) as Json;

  it('lists leads who sent a receipt nobody recorded, even without the payment link', async () => {
    const json = await get('status=receipt');
    expect(json.leads.map((l) => l.contact_id).sort()).toEqual(['shotLink', 'shotOnly']);
    expect(json.leads.find((l) => l.contact_id === 'shotOnly')).toMatchObject({ caller_name: 'Neha', receipt_text: '₹1,000 paid to X' });
    expect(json.stats).toMatchObject({ receipt: 2, pending: 1, paid: 3, closed: 1 });
  });

  it('filters list and counts by caller; a scoped caller gets no caller data', async () => {
    expect((await get('status=all&caller=c1')).leads.map((l) => l.contact_id)).toEqual(['shotOnly']);
    expect((await get('status=all&caller=unassigned')).stats).toMatchObject({ pending: 1, paid: 0, receipt: 0 });
    scoped = true;
    const mine = await get('status=receipt');
    scoped = false;
    expect(mine).toMatchObject({ show_callers: false, callers: [] });
    expect(mine.leads.every((l) => l.caller_name === null)).toBe(true);
  });

  it('keeps every id lookup at 100 or fewer (longer URLs fail) and still returns every lead', async () => {
    const tags = tables.contact_tags;
    const contacts = tables.contacts;
    const many = Array.from({ length: 1050 }, (_, i) => `m${i}`);
    tables.contact_tags = many.map((id) => ({ contact_id: id, tag_id: 't-link', created_at: '2026-12-08T10:00:00Z' }));
    tables.contacts = many.map((id) => ({ id, name: id, phone: id, account_id: 'a', assigned_caller_id: 'c1' }));
    biggestIn = 0;
    const json = await get('status=pending');
    tables.contact_tags = tags;
    tables.contacts = contacts;
    expect(json.leads).toHaveLength(1050);
    expect(biggestIn).toBeLessThanOrEqual(100);
  });
});

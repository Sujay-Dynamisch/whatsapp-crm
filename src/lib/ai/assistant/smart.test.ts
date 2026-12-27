import { beforeEach, describe, expect, it, vi } from 'vitest';

const { generateReply } = vi.hoisted(() => ({ generateReply: vi.fn() }));
vi.mock('@/lib/ai/generate', () => ({ generateReply }));

import { runAssistant } from './assistant';
import { runTool } from './tools';

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;

/** In-memory stand-in with working filters. */
function db() {
  return {
    from(table: string) {
      let rows = [...(tables[table] ?? [])];
      let one = false;
      const b: Record<string, unknown> = {};
      const keep = (f: (r: Row) => boolean) => ((rows = rows.filter(f)), b);
      b.select = b.order = () => b;
      b.eq = (c: string, v: unknown) => keep((r) => r[c] === v);
      b.neq = (c: string, v: unknown) => keep((r) => r[c] !== v);
      b.is = (c: string, v: unknown) => keep((r) => (r[c] ?? null) === v);
      b.in = (c: string, v: unknown[]) => keep((r) => v.includes(r[c]));
      b.gte = (c: string, v: string) => keep((r) => String(r[c]) >= v);
      b.lt = (c: string, v: string) => keep((r) => String(r[c]) < v);
      b.ilike = (c: string, p: string) => keep((r) => String(r[c] ?? '').toLowerCase().includes(p.replace(/%/g, '').toLowerCase()));
      b.limit = (n: number) => ((rows = rows.slice(0, n)), b);
      b.range = (lo: number, hi: number) => ((rows = rows.slice(lo, hi + 1)), b);
      b.maybeSingle = () => ((one = true), b);
      b.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: one ? (rows[0] ?? null) : rows, error: null, count: rows.length }).then(ok);
      return b;
    },
  };
}

const A = { account_id: 'a' };
const contact = (id: string, name: string, caller: string | null) => ({ ...A, id, name, phone: `9198765432${id}`, assigned_caller_id: caller, created_at: `2026-12-${id}T10:00:00Z` });
const tagRow = (contact_id: string, tag_id: string) => ({ contact_id, tag_id, created_at: '2026-12-20T10:00:00Z' });

beforeEach(() => {
  generateReply.mockReset();
  tables = {
    profiles: [
      { ...A, user_id: 'c1', full_name: 'Neha Jethwa' },
      { ...A, user_id: 'c2', full_name: 'Purvi Doshi' },
    ],
    callers: [{ ...A, user_id: 'c1' }, { ...A, user_id: 'c2' }],
    tags: ['not_on_whatsapp', 'paid', 'payment_link_sent', 'payment_screenshot'].map((name) => ({ ...A, id: name, name })),
    contacts: [contact('11', 'Sandeep Kumar', 'c1'), contact('12', 'Anita', 'c2'), contact('13', 'Ravi', 'c1'), contact('14', 'Meena', null)],
    contact_tags: [tagRow('11', 'not_on_whatsapp'), tagRow('12', 'not_on_whatsapp'), tagRow('12', 'paid'), tagRow('13', 'payment_link_sent'), tagRow('14', 'payment_screenshot')],
    payment_installments: [{ ...A, contact_id: '11', amount: 1000, paid_on: '2026-12-20', created_at: '2026-12-20T10:00:00Z' }],
    payment_plans: [{ ...A, contact_id: '11', total_price: 13600, created_at: '2026-12-20T10:00:00Z' }],
  };
});

const ctx = (callerId?: string) => ({ db: db() as never, accountId: 'a', tzOffsetMin: -330, callerId });
const namesOf = (r: Awaited<ReturnType<typeof runTool>>) => r.table?.rows.map((x) => x.name).sort();

describe('tools understand loose words', () => {
  it('finds the tag from what the user typed, and says so', async () => {
    const r = await runTool(ctx(), { tool: 'leads', args: { tag: 'list of not on whatsap' } });
    expect(namesOf(r)).toEqual(['Anita', 'Sandeep Kumar']);
    expect(r.note).toContain('not_on_whatsapp');
  });

  it('combines tags, without_tags and a misspelled caller', async () => {
    expect(namesOf(await runTool(ctx(), { tool: 'leads', args: { tags: ['not on whatsapp'], without_tags: ['paid'] } }))).toEqual(['Sandeep Kumar']);
    expect(namesOf(await runTool(ctx(), { tool: 'leads', args: { tags: ['not on whatsapp'], caller: 'purvee' } }))).toEqual(['Anita']);
  });

  it('an unknown tag lists the real ones', async () => {
    await expect(runTool(ctx(), { tool: 'leads', args: { tag: 'vip' } })).rejects.toThrow(/not_on_whatsapp/);
  });

  it('finds a lead with a misspelled name', async () => {
    const r = await runTool(ctx(), { tool: 'leads', args: { search: 'sandip' } });
    expect(namesOf(r)).toEqual(['Sandeep Kumar']);
  });

  it('payments follow the Payments page', async () => {
    const st = async (status: string) => (await runTool(ctx(), { tool: 'payments', args: { status } })).table!.rows.map((x) => [x.name, x.status, x.balance]);
    expect(await st('part paid')).toEqual([['Sandeep Kumar', 'Part paid', 12600]]);
    expect((await st('paid')).map((x) => x[0]).sort()).toEqual(['Anita', 'Sandeep Kumar']);
    expect(await st('unpaid')).toEqual([['Ravi', 'Not paid yet', null]]);
    expect(await st('screenshot')).toEqual([['Meena', 'Receipt to verify', null]]);
  });
});

describe('a caller still only sees their own leads', () => {
  it('in every new tool', async () => {
    expect(namesOf(await runTool(ctx('c1'), { tool: 'leads', args: { tag: 'not on whatsapp' } }))).toEqual(['Sandeep Kumar']);
    expect(namesOf(await runTool(ctx('c1'), { tool: 'payments', args: { status: 'all' } }))).toEqual(['Ravi', 'Sandeep Kumar']);
    await expect(runTool(ctx('c1'), { tool: 'lead_details', args: { search: 'Anita' } })).rejects.toThrow('No lead found');
    await expect(runTool(ctx('c1'), { tool: 'lead_details', args: { search: 'Anitaa' } })).rejects.toThrow('No lead found');
    const t = await runTool(ctx('c1'), { tool: 'tags' });
    expect(t.table?.rows.find((x) => x.tag === 'not_on_whatsapp')?.leads).toBe(1);
  });
});

describe('second look', () => {
  const reply = (o: unknown) => generateReply.mockResolvedValueOnce({ text: JSON.stringify(o) });
  const go = () => runAssistant({ config: {} as never, ctx: ctx(), messages: [{ role: 'user', content: 'x' }] });

  it('fixes a failed call once and drops the error', async () => {
    reply({ calls: [{ tool: 'leads', args: { tag: 'vip' } }] });
    reply({ calls: [{ tool: 'leads', args: { tag: 'paid' } }] });
    reply({ text: 'One lead.' });
    const r = await go();
    expect(r.text).toBe('One lead.');
    expect(r.tables.map((t) => t.total)).toEqual([1]);
    expect(r.notes).toEqual([]);
    expect(generateReply).toHaveBeenCalledTimes(3);
  });

  it('never loops: at most three model calls', async () => {
    for (let i = 0; i < 5; i++) reply({ calls: [{ tool: 'leads', args: { search: `x${i}` } }] });
    await go();
    expect(generateReply).toHaveBeenCalledTimes(3);
  });

  it('the plan prompt knows the real tags', async () => {
    reply({ text: 'hi' });
    await go();
    expect(generateReply.mock.calls[0][0].systemPrompt).toContain('Tags in this account: not_on_whatsapp, paid');
  });
});

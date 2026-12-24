import { beforeEach, describe, expect, it, vi } from 'vitest';

const { generateReply } = vi.hoisted(() => ({ generateReply: vi.fn() }));
vi.mock('@/lib/ai/generate', () => ({ generateReply }));

import { SENT_MARK, draftNote, stripAppNotes } from './app-note';
import { runAssistant } from './assistant';
import { NOTHING_SENT_NOTE, claimsAction, lookupPattern, parseSendRequests } from './message-drafts';

type Row = Record<string, unknown>;
const now = () => new Date().toISOString();
let tables: Record<string, Row[]>;

/** Small in-memory stand-in: eq / in / ilike / gte really filter. */
function db() {
  return {
    from(table: string) {
      let rows = [...(tables[table] ?? [])];
      const b: Record<string, unknown> = {};
      const keep = (f: (r: Row) => boolean) => ((rows = rows.filter(f)), b);
      b.select = () => b;
      b.order = () => b;
      b.eq = (c: string, v: unknown) => keep((r) => r[c] === v);
      b.in = (c: string, v: unknown[]) => keep((r) => v.includes(r[c]));
      b.gte = (c: string, v: string) => keep((r) => String(r[c]) >= v);
      b.ilike = (c: string, p: string) => keep((r) => String(r[c] ?? '').toLowerCase().includes(p.replace(/%/g, '').toLowerCase()));
      b.limit = (n: number) => ((rows = rows.slice(0, n)), b);
      b.maybeSingle = async () => ({ data: rows[0] ?? null, error: null });
      b.then = (ok: (v: unknown) => unknown) => ok({ data: rows, error: null });
      return b;
    },
  };
}

const lead = (id: string, name: string, phone: string, caller = 'c1') => ({ id, name, phone, account_id: 'a', assigned_caller_id: caller });
const ask = (plan: unknown, callerId?: string) => {
  generateReply.mockResolvedValueOnce({ text: typeof plan === 'string' ? plan : JSON.stringify(plan) });
  return runAssistant({
    config: {} as never,
    ctx: { db: db() as never, accountId: 'a', tzOffsetMin: -330, callerId },
    messages: [{ role: 'user', content: 'send Ravi a message' }],
  });
};

beforeEach(() => {
  generateReply.mockReset();
  tables = {
    profiles: [{ user_id: 'c1', full_name: 'Purvi', account_id: 'a' }],
    callers: [],
    contacts: [lead('1', 'Ravi Sharma', '919876543210'), lead('2', 'Ravi Patel', '919812345678', 'c2'), lead('3', 'Meena', '919800000003')],
    conversations: [{ id: 'v1', contact_id: '1', account_id: 'a', last_customer_message_at: now() }],
    messages: [],
    contact_tags: [{ contact_id: '3', tags: { name: 'unsubscribe' } }],
  };
});

describe('no fake "done"', () => {
  it('flags an answer that says it sent something', async () => {
    const r = await ask({ text: "Done! I've sent the message to Ravi." });
    expect(r.drafts).toEqual([]);
    expect(r.notes).toEqual([NOTHING_SENT_NOTE]);
  });

  it.each(['Done.', 'Your message has been sent successfully', 'I have updated the lead', 'Message bhej diya hai'])('claim: %s', (t) => expect(claimsAction(t)).toBe(true));
  it.each(['You have 12 new leads', "I can't send broadcasts", 'Tap Send to send it', 'Here is a draft'])('no claim: %s', (t) => expect(claimsAction(t)).toBe(false));
  it('a fact about broadcast data is fine', () => expect(claimsAction('The message was delivered to 40 people', true)).toBe(false));

  it('no warning when the user really sent it before', async () => {
    generateReply.mockResolvedValueOnce({ text: JSON.stringify({ text: 'Yes, it was sent to Ravi.' }) });
    const r = await runAssistant({
      config: {} as never,
      ctx: { db: db() as never, accountId: 'a', tzOffsetMin: -330 },
      messages: [
        { role: 'user', content: 'send hi to Ravi' },
        { role: 'assistant', content: draftNote('Ravi', 'hi', 'sent') },
        { role: 'user', content: 'did it go?' },
      ],
    });
    expect(r.notes).toEqual([]);
  });

  it('replaces a "sent" claim next to a card, and drops copied app notes', async () => {
    const r = await ask({ text: 'Sent it!', send: [{ to: '9876543210', text: 'Hello' }] });
    expect(r.text).not.toMatch(/sent/i);
    expect(r.drafts).toHaveLength(1);
    expect(stripAppNotes(`Hi\n${SENT_MARK} by the user to Ravi: "x")`)).toBe('Hi');
  });
});

describe('message cards', () => {
  it('finds the lead by phone, with the 24-hour state', async () => {
    const r = await ask({ text: 'Check it', send: [{ to: '+91 98765 43210', text: 'Hello' }] });
    expect(r.drafts[0].people).toEqual([{ contactId: '1', name: 'Ravi Sharma', phone: '919876543210', caller: 'Purvi', windowOpen: true, blocked: null }]);
  });

  it('two leads with the name: the user picks', async () => {
    const r = await ask({ send: [{ to: 'Ravi', text: 'Hello' }] });
    expect(r.drafts[0].people.map((p) => p.windowOpen)).toEqual([true, false]);
  });

  it("a caller never gets someone else's lead", async () => {
    expect((await ask({ send: [{ to: 'Ravi', text: 'Hello' }] }, 'c1')).drafts[0].people.map((p) => p.contactId)).toEqual(['1']);
    const other = await ask({ send: [{ to: '9812345678', text: 'Hello' }] }, 'c1');
    expect(other.drafts).toEqual([]);
    expect(other.notes[0]).toMatch(/No lead found/);
  });

  it('marks unsubscribed leads', async () => {
    expect((await ask({ send: [{ to: 'Meena', text: 'Hello' }] })).drafts[0].people[0].blocked).toMatch(/unsubscribed/);
  });

  it('a question wins over a message', async () => {
    const r = await ask({ ask: { question: 'Which Ravi?', options: [] }, send: [{ to: 'Ravi', text: 'x' }] });
    expect(r.ask?.question).toBe('Which Ravi?');
    expect(r.drafts).toEqual([]);
  });
});

describe('helpers', () => {
  it('reads send requests safely', () => {
    expect(parseSendRequests([{ to: 919876543210, text: ' Hi ' }, { to: 'x' }, null])).toEqual([{ to: '919876543210', text: 'Hi' }]);
    expect(parseSendRequests('nope')).toEqual([]);
  });
  it('looks up by phone or name', () => {
    expect(lookupPattern('Ravi (+91 98765-43210)')).toEqual({ column: 'phone', pattern: '%9876543210%' });
    expect(lookupPattern('Ra%vi_')).toEqual({ column: 'name', pattern: '%Ra vi%' });
    expect(lookupPattern('%')).toBeNull();
  });
  it('only a real send is noted as SENT', () => {
    expect(draftNote('Ravi', 'Hi', 'sent')).toContain(SENT_MARK);
    for (const s of [undefined, 'unknown', 'cancelled'] as const) expect(draftNote('Ravi', 'Hi', s)).not.toContain(SENT_MARK);
  });
});

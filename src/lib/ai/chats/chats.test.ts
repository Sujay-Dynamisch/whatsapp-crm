import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

import { isHousekeepingTime, tidyChats } from './archive';
import { chatTitle, dropQuestion, listChats, ownChat, parseQuestion, readFile, readMessages, saveAnswer, saveDraftResult, saveQuestion, tablePath, type ChatRow } from './store';

type Row = Record<string, unknown>;

/** A small in-memory stand-in for the three tables and the bucket. */
function fakeDb() {
  const t: Record<string, Row[]> = { ai_chats: [], ai_chat_messages: [], ai_chat_trash: [] };
  const files = new Map<string, Buffer>();
  let seq = 0;
  const from = (name: string) => {
    const tests: ((r: Row) => boolean)[] = [];
    let op: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select';
    let value: Row | Row[] = {};
    let order: [string, boolean] | null = null;
    let range: [number, number] = [0, Infinity];
    let one = false;
    const run = () => {
      const hit = (r: Row) => tests.every((f) => f(r));
      let out: Row[] = [];
      if (op === 'insert' || op === 'upsert') {
        for (const v of [value].flat()) {
          const id = v.id ?? v.prefix;
          if (t[name].some((r) => (r.id ?? r.prefix) === id)) {
            if (op === 'upsert') continue;
            return { data: null, error: { message: 'duplicate key' } };
          }
          if (name === 'ai_chat_messages' && !t.ai_chats.some((c) => c.id === v.chat_id)) return { data: null, error: { message: 'foreign key' } };
          const row = { created_at: new Date().toISOString(), updated_at: new Date().toISOString(), archive_path: null, draft_results: null, seq: ++seq, ...v };
          t[name].push(row);
          out.push(row);
        }
      } else if (op === 'update') {
        out = t[name].filter(hit);
        out.forEach((r) => Object.assign(r, value));
      } else if (op === 'delete') {
        const gone = t[name].filter(hit);
        t[name] = t[name].filter((r) => !gone.includes(r));
        if (name === 'ai_chats')
          for (const c of gone) {
            t.ai_chat_messages = t.ai_chat_messages.filter((m) => m.chat_id !== c.id);
            t.ai_chat_trash.push({ prefix: `${c.account_id}/${c.id}` });
          }
      } else {
        out = t[name].filter(hit);
        if (order) {
          const [k, asc] = order;
          out = [...out].sort((a, b) => ((a[k] as string) < (b[k] as string) ? -1 : 1) * (asc ? 1 : -1));
        }
        out = out.slice(range[0], range[1] + 1).map((r) => ({ ...r }));
      }
      return { data: one ? (out[0] ?? null) : out, error: null };
    };
    const q: Record<string, unknown> = {
      select: () => q,
      insert: (v: Row) => ((op = 'insert'), (value = v), q),
      upsert: (v: Row[]) => ((op = 'upsert'), (value = v), q),
      update: (v: Row) => ((op = 'update'), (value = v), q),
      delete: () => ((op = 'delete'), q),
      eq: (k: string, v: unknown) => (tests.push((r) => r[k] === v), q),
      is: (k: string, v: unknown) => (tests.push((r) => r[k] === v), q),
      in: (k: string, v: unknown[]) => (tests.push((r) => v.includes(r[k])), q),
      lt: (k: string, v: never) => (tests.push((r) => (r[k] as never) < v), q),
      lte: (k: string, v: never) => (tests.push((r) => (r[k] as never) <= v), q),
      order: (k: string, o?: { ascending?: boolean }) => ((order = [k, o?.ascending !== false]), q),
      limit: (l: number) => ((range = [0, l - 1]), q),
      range: (a: number, b: number) => ((range = [a, b]), q),
      single: () => ((one = true), q),
      maybeSingle: () => ((one = true), q),
      then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, no),
    };
    return q;
  };
  const storage = {
    from: () => ({
      upload: async (p: string, b: Buffer) => (files.set(p, b), { data: {}, error: null }),
      download: async (p: string) => (files.has(p) ? { data: new Blob([new Uint8Array(files.get(p)!)]), error: null } : { data: null, error: { message: 'not found' } }),
      list: async (prefix: string) => ({ data: [...files.keys()].filter((f) => f.startsWith(`${prefix}/`)).map((f) => ({ name: f.slice(prefix.length + 1) })), error: null }),
      remove: async (ps: string[]) => (ps.forEach((p) => files.delete(p)), { data: [], error: null }),
    }),
  };
  return { db: { from, storage } as unknown as SupabaseClient, t, files };
}

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const me = { accountId: id(900), userId: id(901) };
const ask = (chat: number, msg: number, text = 'Show unpaid leads') => ({ chatId: id(chat), messageId: id(msg), text, payload: text, files: [] });
const agoDays = (d: number) => new Date(Date.now() - d * 864e5).toISOString();

describe('AI chat store', () => {
  it('saves the question first, then the answer, and continues the same chat', async () => {
    const { db, t } = fakeDb();
    const chat = (await saveQuestion(db, me, 'assistant', ask(1, 11)))!;
    expect(chat.title).toBe('Show unpaid leads');
    expect(t.ai_chat_messages).toHaveLength(1);
    expect(await saveAnswer(db, chat, { content: 'Here', payload: 'Here' })).toBeTruthy();
    await saveQuestion(db, me, 'assistant', ask(1, 12, 'and paid?'));
    const { messages, hasMore } = await readMessages(db, chat);
    expect(messages.map((m) => m.content)).toEqual(['Show unpaid leads', 'Here', 'and paid?']);
    expect(hasMore).toBe(false);
    expect((await listChats(db, me, 'assistant')).chats).toHaveLength(1);
    expect((await listChats(db, me, 'bot')).chats).toHaveLength(0);
  });

  it("keeps out everyone else: another person can't open, list or write to it", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { db, t } = fakeDb();
    await saveQuestion(db, me, 'assistant', ask(1, 11));
    for (const other of [{ ...me, userId: id(902) }, { ...me, accountId: id(903) }]) {
      expect(await ownChat(db, other, id(1))).toBeNull();
      expect((await listChats(db, other, 'assistant')).chats).toHaveLength(0);
      expect(await saveQuestion(db, other, 'assistant', ask(1, 13))).toBeNull();
    }
    expect(t.ai_chat_messages).toHaveLength(1);
    vi.restoreAllMocks();
  });

  it('takes the question back when the AI failed', async () => {
    const { db, t } = fakeDb();
    const chat = (await saveQuestion(db, me, 'assistant', ask(1, 11)))!;
    await dropQuestion(db, chat, id(11));
    expect(t.ai_chats).toHaveLength(0);
  });

  it('keeps 100 rows of a long table and the whole table in a file', async () => {
    const { db, t } = fakeDb();
    const chat = (await saveQuestion(db, me, 'assistant', ask(1, 11)))!;
    const rows = Array.from({ length: 250 }, (_, i) => ({ name: `Lead ${i}` }));
    const answer = (await saveAnswer(db, chat, { content: 'x', payload: 'x', reply: { tables: [{ rows, total: 250 }, { rows: rows.slice(0, 5), total: 5 }] } }))!;
    const tables = (t.ai_chat_messages[1].reply as { tables: { rows: unknown[]; saved?: number }[] }).tables;
    expect(tables.map((x) => [x.rows.length, x.saved])).toEqual([[100, 250], [5, undefined]]);
    expect(await readFile<unknown[]>(db, tablePath(chat, answer, 0))).toEqual(rows);
  });

  it('remembers what happened to a message card and refuses unknown states', async () => {
    const { db, t } = fakeDb();
    const chat = (await saveQuestion(db, me, 'assistant', ask(1, 11)))!;
    const a = (await saveAnswer(db, chat, { content: 'x', payload: 'x' }))!;
    expect(await saveDraftResult(db, chat, a, 0, { state: 'sent', who: 'A' })).toBe(true);
    expect(await saveDraftResult(db, chat, a, 0, { state: 'hacked' })).toBe(false);
    expect(await saveDraftResult(db, { ...chat, id: id(2) }, a, 0, { state: 'sent' })).toBe(false);
    expect((t.ai_chat_messages[1].draft_results as Row)[0]).toMatchObject({ state: 'sent' });
  });

  it('checks ids and makes short titles', () => {
    expect(parseQuestion({ id: 'x', messageId: id(1) }, 'p')).toBeNull();
    expect(parseQuestion(undefined, 'p')).toBeNull();
    expect(chatTitle('a'.repeat(80))).toHaveLength(60);
    expect(chatTitle('', [{ name: 'list.pdf' }])).toBe('list.pdf');
  });
});

describe('AI chat clean-up', () => {
  it('runs only at 3 at night in India', () => {
    expect(isHousekeepingTime(new Date('2026-12-26T21:35:00Z'))).toBe(true);
    expect(isHousekeepingTime(new Date('2026-12-26T21:36:00Z'))).toBe(false);
    expect(isHousekeepingTime(new Date('2026-12-26T03:00:00Z'))).toBe(false);
  });

  it('archives after 90 days and brings the chat back complete when opened', async () => {
    const { db, t } = fakeDb();
    for (let m = 0; m < 5; m++) await saveQuestion(db, me, 'assistant', ask(1, 10 + m, `q${m}`));
    await saveQuestion(db, me, 'assistant', ask(2, 30, 'new one'));
    t.ai_chats[0].updated_at = agoDays(91);
    expect(await tidyChats(db)).toEqual({ archived: 1, deleted: 0, cleaned: 0 });
    expect(t.ai_chat_messages.map((m) => m.content)).toEqual(['new one']);
    const chat = (await ownChat(db, me, id(1))) as ChatRow;
    expect(chat.archive_path).toBeTruthy();
    expect((await readMessages(db, chat)).messages.map((m) => m.content)).toEqual(['q0', 'q1', 'q2', 'q3', 'q4']);
    expect(await tidyChats(db)).toEqual({ archived: 0, deleted: 0, cleaned: 0 });
  });

  it('loses nothing when the chat is opened in the middle of archiving', async () => {
    const { db, t } = fakeDb();
    await saveQuestion(db, me, 'assistant', ask(1, 11, 'keep me'));
    t.ai_chats[0].updated_at = agoDays(91);
    const real = db.from.bind(db);
    db.from = ((name: string) => {
      const q = real(name) as unknown as Record<string, unknown>;
      const del = q.delete as () => unknown;
      q.delete = () => {
        if (name === 'ai_chat_messages') t.ai_chats[0].archive_path = null;
        return del();
      };
      return q;
    }) as never;
    await tidyChats(db);
    expect(t.ai_chat_messages.map((m) => m.content)).toEqual(['keep me']);
  });

  it('deletes after one year, files too', async () => {
    const { db, t, files } = fakeDb();
    const chat = (await saveQuestion(db, me, 'assistant', ask(1, 11)))!;
    await saveAnswer(db, chat, { content: 'x', payload: 'x', reply: { tables: [{ rows: Array(150).fill({ a: 1 }), total: 150 }] } });
    expect(files.size).toBe(1);
    t.ai_chats[0].updated_at = agoDays(366);
    expect(await tidyChats(db)).toEqual({ archived: 0, deleted: 1, cleaned: 1 });
    expect([t.ai_chats.length, t.ai_chat_messages.length, t.ai_chat_trash.length, files.size]).toEqual([0, 0, 0, 0]);
  });
});

import { describe, expect, it, beforeEach } from 'vitest';
import { gunzipSync } from 'node:zlib';
import type { SupabaseClient } from '@supabase/supabase-js';

import { buildArchiveCsv, csvCell, previewArchive, runArchive, CSV_HEADER, MAX_LEADS_PER_RUN } from './leads';

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let files: Map<string, Buffer>;
let candidates: { contact_id: string; conversation_id: string }[];
let failUpload: boolean;
let hideUpload: boolean;
let failRecord: boolean;
let onUpload: (() => void) | null;
let seq = 0;

function fakeDb(): SupabaseClient {
  return {
    rpc: async (name: string, args: Record<string, unknown>) => {
      expect(name).toBe('lead_archive_candidates');
      return { data: candidates.slice(0, Number(args.p_limit)), error: null };
    },
    from(table: string) {
      const preds: ((r: Row) => boolean)[] = [];
      let op: 'select' | 'insert' | 'delete' | 'update' = 'select';
      let patch: Row = {};
      let inserted: Row | null = null;
      let head = false;
      let single = false;
      let range: [number, number] | null = null;
      const run = () => {
        const rows = (tables[table] ??= []);
        if (op === 'insert') {
          if (table === 'lead_archives' && failRecord) return { data: null, error: { message: 'boom' } };
          const row = { id: `rec-${++seq}`, ...inserted };
          rows.push(row);
          return { data: single ? row : [row], error: null };
        }
        const hit = rows.filter((r) => preds.every((p) => p(r)));
        if (op === 'delete') {
          tables[table] = rows.filter((r) => !hit.includes(r));
          return { data: null, error: null };
        }
        if (op === 'update') {
          for (const r of hit) Object.assign(r, patch);
          return { data: null, error: null };
        }
        if (head) return { data: null, count: hit.length, error: null };
        let out = [...hit].sort((a, b) => String(a.id).localeCompare(String(b.id)));
        if (range) out = out.slice(range[0], range[1] + 1);
        if (table === 'contact_tags') out = out.map((r) => ({ contact_id: r.contact_id, tags: { name: r.tag } }));
        return { data: out.map((r) => ({ ...r })), error: null };
      };
      const b: Record<string, unknown> = {
        select: (_c?: string, o?: { head?: boolean }) => ((head = !!o?.head), b),
        insert: (r: Row) => ((op = 'insert'), (inserted = r), b),
        delete: () => ((op = 'delete'), b),
        update: (p: Row) => ((op = 'update'), (patch = p), b),
        eq: (c: string, v: unknown) => (preds.push((r) => r[c] === v), b),
        in: (c: string, vs: unknown[]) => (preds.push((r) => vs.includes(r[c])), b),
        lt: (c: string, v: string) => (preds.push((r) => String(r[c]) < v), b),
        order: () => b,
        range: (f: number, t: number) => ((range = [f, t]), b),
        single: () => ((single = true), b),
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
      };
      return b;
    },
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string, body: Buffer) => {
          expect(bucket).toBe('lead-archives');
          if (failUpload) return { data: null, error: { message: 'storage down' } };
          if (!hideUpload) files.set(path, body);
          onUpload?.();
          return { data: { path }, error: null };
        },
        list: async (dir: string, o: { search: string }) => ({
          data: [...files.keys()].filter((k) => k.startsWith(`${dir}/`) && k.endsWith(o.search)).map((k) => ({ name: k.slice(dir.length + 1) })),
          error: null,
        }),
      }),
    },
  } as unknown as SupabaseClient;
}

const NOW = new Date('2027-03-01T10:00:00Z');

beforeEach(() => {
  seq = 0;
  files = new Map();
  failUpload = hideUpload = failRecord = false;
  onUpload = null;
  candidates = [
    { contact_id: 'c1', conversation_id: 'v1' },
    { contact_id: 'c2', conversation_id: 'v2' },
  ];
  tables = {
    contacts: [
      { id: 'c1', account_id: 'acct', name: 'Asha', phone: '+919800000001', email: null, created_at: '2026-10-01T00:00:00Z' },
      { id: 'c2', account_id: 'acct', name: 'Ravi, "R"', phone: '+919800000002', email: 'r@x.in', created_at: '2026-10-02T00:00:00Z' },
      { id: 'c3', account_id: 'acct', name: 'Active', phone: '+919800000003', email: null, created_at: '2026-10-03T00:00:00Z' },
    ],
    contact_tags: [
      { contact_id: 'c1', tag: 'closed_lost' },
      { contact_id: 'c2', tag: 'unsubscribe' },
    ],
    conversations: [
      { id: 'v1', account_id: 'acct', contact_id: 'c1', history_archived_at: null },
      { id: 'v2', account_id: 'acct', contact_id: 'c2', history_archived_at: null },
      { id: 'v3', account_id: 'acct', contact_id: 'c3', history_archived_at: null },
    ],
    messages: [
      { id: 'm1', conversation_id: 'v1', sender_type: 'bot', content_type: 'template', content_text: 'Hi Asha', media_url: null, template_name: 'sg_registration_confirmed', status: 'read', created_at: '2026-10-01T10:00:00Z' },
      { id: 'm2', conversation_id: 'v1', sender_type: 'customer', content_type: 'text', content_text: '=SUM(A1)', media_url: null, template_name: null, status: 'delivered', created_at: '2026-10-01T11:00:00Z' },
      { id: 'm3', conversation_id: 'v2', sender_type: 'customer', content_type: 'text', content_text: 'STOP', media_url: null, template_name: null, status: 'delivered', created_at: '2026-10-02T10:00:00Z' },
      { id: 'm9', conversation_id: 'v3', sender_type: 'customer', content_type: 'text', content_text: 'still active', media_url: null, template_name: null, status: 'delivered', created_at: '2027-02-28T10:00:00Z' },
    ],
    lead_archives: [],
  };
});

const ids = (t: string) => tables[t].map((r) => r.id).sort();

describe('csv', () => {
  it('quotes commas/quotes/newlines and neutralises spreadsheet formulas', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"');
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell(' =1+1')).toBe("' =1+1");
    expect(csvCell('\n=1+1')).toBe("\"'\n=1+1\"");
    expect(csvCell('-')).toBe("'-");
    expect(csvCell('hello - world')).toBe('hello - world');
    expect(csvCell(null)).toBe('');
  });

  it('one row per message with the lead details, grouped by lead in time order', () => {
    const csv = buildArchiveCsv(
      [{ id: 'c1', name: 'Asha', phone: '+91', email: null, created_at: 'x' }],
      new Map([['c1', ['closed_lost', 'paid?']]]),
      new Map([['v1', 'c1']]),
      [
        { id: 'b', conversation_id: 'v1', sender_type: 'customer', content_type: 'text', content_text: 'second', media_url: null, template_name: null, status: null, created_at: '2026-10-02' },
        { id: 'a', conversation_id: 'v1', sender_type: 'bot', content_type: 'text', content_text: 'first', media_url: null, template_name: null, status: null, created_at: '2026-10-01' },
      ],
    );
    const lines = csv.trim().split('\r\n');
    expect(lines[0]).toBe(CSV_HEADER.join(','));
    expect(lines[1]).toContain('first');
    expect(lines[2]).toContain('second');
    expect(lines[1]).toContain('closed_lost; paid?');
  });
});

describe('runArchive', () => {
  it('no finished leads → nothing written or deleted', async () => {
    candidates = [];
    const r = await runArchive(fakeDb(), { accountId: 'acct', userId: 'u1', now: NOW });
    expect(r).toMatchObject({ leads: 0, messages: 0, archiveId: null });
    expect(files.size).toBe(0);
    expect(ids('messages')).toEqual(['m1', 'm2', 'm3', 'm9']);
  });

  it('writes one gzip CSV, records it, then deletes exactly the archived messages and marks the chats', async () => {
    const r = await runArchive(fakeDb(), { accountId: 'acct', userId: 'u1', now: NOW });
    expect(r).toMatchObject({ leads: 2, messages: 3, more: false });
    expect(r.filePath).toBe('acct/leads-2027-03-01T10-00-00-000Z.csv.gz');
    const csv = gunzipSync(files.get(r.filePath!)!).toString('utf8');
    expect(csv.split('\r\n')[0]).toBe(CSV_HEADER.join(','));
    expect(csv).toContain('Hi Asha');
    expect(csv).toContain("'=SUM(A1)");
    expect(csv).toContain('"Ravi, ""R"""');
    expect(csv).toContain('unsubscribe');
    expect(csv).not.toContain('still active');
    expect(tables.lead_archives).toEqual([
      expect.objectContaining({ account_id: 'acct', created_by: 'u1', file_path: r.filePath, leads: 2, messages: 3, idle_days: 60, bytes: r.bytes }),
    ]);
    expect(ids('messages')).toEqual(['m9']); // the active lead's chat is untouched
    expect(tables.conversations.map((c) => c.history_archived_at)).toEqual([NOW.toISOString(), NOW.toISOString(), null]);
    // Contacts and tags (incl. the STOP/unsubscribe tag) stay.
    expect(ids('contacts')).toEqual(['c1', 'c2', 'c3']);
    expect(tables.contact_tags).toHaveLength(2);
  });

  it('a reply that arrives while the file is being written is NOT deleted', async () => {
    onUpload = () => tables.messages.push({ id: 'm4', conversation_id: 'v1', sender_type: 'customer', content_type: 'text', content_text: 'hello again', media_url: null, template_name: null, status: 'delivered', created_at: '2027-03-01T10:00:01Z' });
    await runArchive(fakeDb(), { accountId: 'acct', userId: 'u1', now: NOW });
    expect(ids('messages')).toEqual(['m4', 'm9']);
  });

  it('a recent message in a finished lead (newer than the idle cutoff) is never archived or deleted', async () => {
    tables.messages.push({ id: 'm5', conversation_id: 'v2', sender_type: 'customer', content_type: 'text', content_text: 'back again', media_url: null, template_name: null, status: 'delivered', created_at: '2027-02-27T10:00:00Z' });
    const r = await runArchive(fakeDb(), { accountId: 'acct', userId: 'u1', now: NOW });
    expect(r.messages).toBe(3);
    expect(ids('messages')).toEqual(['m5', 'm9']);
    expect(gunzipSync(files.values().next().value!).toString('utf8')).not.toContain('back again');
  });

  it('stops at the message cap on a whole lead and reports more', async () => {
    const r = await runArchive(fakeDb(), { accountId: 'acct', userId: 'u1', now: NOW, maxMessages: 2 });
    expect(r).toMatchObject({ leads: 1, messages: 2, more: true });
    expect(ids('messages')).toEqual(['m3', 'm9']);
    expect(tables.conversations.find((c) => c.id === 'v2')?.history_archived_at).toBeNull();
  });

  it('a lead with more than 1000 tags rows still gets every tag (paged)', async () => {
    for (let i = 0; i < 1005; i++) tables.contact_tags.push({ contact_id: 'c1', tag: `t${String(i).padStart(4, '0')}` });
    await runArchive(fakeDb(), { accountId: 'acct', userId: 'u1', now: NOW });
    const csv = gunzipSync(files.values().next().value!).toString('utf8');
    expect(csv).toContain('t1004');
  });

  it('upload fails → nothing recorded, nothing deleted', async () => {
    failUpload = true;
    await expect(runArchive(fakeDb(), { accountId: 'acct', userId: 'u1', now: NOW })).rejects.toThrow(/upload/);
    expect(tables.lead_archives).toHaveLength(0);
    expect(ids('messages')).toEqual(['m1', 'm2', 'm3', 'm9']);
  });

  it('file missing after upload → nothing deleted', async () => {
    hideUpload = true;
    await expect(runArchive(fakeDb(), { accountId: 'acct', userId: 'u1', now: NOW })).rejects.toThrow(/nothing deleted/);
    expect(ids('messages')).toEqual(['m1', 'm2', 'm3', 'm9']);
  });

  it('record insert fails → file kept, nothing deleted', async () => {
    failRecord = true;
    await expect(runArchive(fakeDb(), { accountId: 'acct', userId: 'u1', now: NOW })).rejects.toThrow(/nothing deleted/);
    expect(files.size).toBe(1);
    expect(ids('messages')).toEqual(['m1', 'm2', 'm3', 'm9']);
  });

  it(`at most ${MAX_LEADS_PER_RUN} leads per run; reports more`, async () => {
    candidates = Array.from({ length: MAX_LEADS_PER_RUN + 3 }, (_, i) => ({ contact_id: `x${i}`, conversation_id: `y${i}` }));
    const p = await previewArchive(fakeDb(), 'acct', 60, NOW);
    expect(p).toMatchObject({ leads: MAX_LEADS_PER_RUN, more: true, idleDays: 60 });
  });

  it('preview counts without changing anything', async () => {
    const p = await previewArchive(fakeDb(), 'acct', 60, NOW);
    expect(p).toEqual({ leads: 2, messages: 3, idleDays: 60, more: false });
    expect(files.size).toBe(0);
    expect(ids('messages')).toEqual(['m1', 'm2', 'm3', 'm9']);
  });
});

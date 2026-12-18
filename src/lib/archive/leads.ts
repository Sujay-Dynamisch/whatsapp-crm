// ============================================================
// Lead archive (migration 116): finished leads' chat history → one
// compressed CSV in the private `lead-archives` bucket, then those exact
// messages are deleted. Contacts, tags (incl. STOP), conversations and
// payments stay. Runs with the service role; the API checks the user.
//
// Order is what keeps it safe:
//   1. pick finished leads (lead_archive_candidates, SQL)
//   2. read their messages (snapshot of ids)
//   3. build + gzip the CSV, upload it, check the upload is there
//   4. record it in lead_archives
//   5. delete only the snapshotted message ids (a reply that arrives
//      meanwhile is never deleted), mark the conversations
// A failure before step 5 deletes nothing; a re-run picks up whatever is
// left.
// ============================================================

import { gzipSync } from 'node:zlib';
import type { SupabaseClient } from '@supabase/supabase-js';

export const ARCHIVE_BUCKET = 'lead-archives';
export const DEFAULT_IDLE_DAYS = 60;
/** Leads per run (one file). */
export const MAX_LEADS_PER_RUN = 500;
/** Keeps one file well under the 50 MB bucket limit and one run well inside 300 s. */
export const MAX_MESSAGES_PER_RUN = 25000;
const CHUNK = 200;

export interface ArchiveCandidate {
  contact_id: string;
  conversation_id: string;
}

interface ContactRow {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  created_at: string | null;
}

interface MessageRow {
  id: string;
  conversation_id: string;
  sender_type: string | null;
  content_type: string | null;
  content_text: string | null;
  media_url: string | null;
  template_name: string | null;
  status: string | null;
  created_at: string;
}

export const CSV_HEADER = [
  'lead_name',
  'phone',
  'email',
  'lead_created_at',
  'tags',
  'message_time',
  'from',
  'type',
  'text',
  'template',
  'media_url',
  'status',
] as const;

/** One CSV cell: neutralise spreadsheet formulas, quote when needed. */
export function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  const safe = /^[\t\r\n]|^\s*[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** CSV text: one row per message, with the lead's details on every row. */
export function buildArchiveCsv(
  contacts: ContactRow[],
  tagsByContact: Map<string, string[]>,
  convToContact: Map<string, string>,
  messages: MessageRow[],
): string {
  const byId = new Map(contacts.map((c) => [c.id, c]));
  const lines = [CSV_HEADER.join(',')];
  const sorted = [...messages].sort(
    (a, b) =>
      (convToContact.get(a.conversation_id) ?? '').localeCompare(convToContact.get(b.conversation_id) ?? '') ||
      a.created_at.localeCompare(b.created_at) ||
      a.id.localeCompare(b.id),
  );
  for (const m of sorted) {
    const cid = convToContact.get(m.conversation_id) ?? '';
    const c = byId.get(cid);
    lines.push(
      [
        c?.name,
        c?.phone,
        c?.email,
        c?.created_at,
        (tagsByContact.get(cid) ?? []).join('; '),
        m.created_at,
        m.sender_type,
        m.content_type,
        m.content_text,
        m.template_name,
        m.media_url,
        m.status,
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return lines.join('\r\n') + '\r\n';
}

async function inChunks<T>(ids: string[], run: (part: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) out.push(...(await run(ids.slice(i, i + CHUNK))));
  return out;
}

export async function findCandidates(db: SupabaseClient, accountId: string, idleDays = DEFAULT_IDLE_DAYS, limit = MAX_LEADS_PER_RUN): Promise<ArchiveCandidate[]> {
  const { data, error } = await db.rpc('lead_archive_candidates', { p_account_id: accountId, p_idle_days: idleDays, p_limit: limit });
  if (error) throw new Error(`lead_archive_candidates: ${error.message}`);
  return (data ?? []) as ArchiveCandidate[];
}

/** All rows of a query, 1000 at a time (the API returns at most 1000 per request). */
async function allPages<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>, label: string): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw new Error(`${label}: ${error.message}`);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}

/**
 * Messages older than `cutoff` in these conversations (oldest leads first),
 * stopping once a run holds `maxMessages`. Anything newer than the cutoff —
 * e.g. a reply that arrives while the run is going — is never touched.
 */
async function loadMessages(db: SupabaseClient, convIds: string[], cutoff: string, maxMessages: number): Promise<{ messages: MessageRow[]; convIds: string[] }> {
  const messages: MessageRow[] = [];
  const kept: string[] = [];
  for (let i = 0; i < convIds.length; i += CHUNK) {
    const part = convIds.slice(i, i + CHUNK);
    const rows = await allPages<MessageRow>(
      (from, to) =>
        db
          .from('messages')
          .select('id, conversation_id, sender_type, content_type, content_text, media_url, template_name, status, created_at')
          .in('conversation_id', part)
          .lt('created_at', cutoff)
          .order('id')
          .range(from, to),
      'messages',
    );
    const byConv = new Map<string, MessageRow[]>();
    for (const m of rows) byConv.set(m.conversation_id, [...(byConv.get(m.conversation_id) ?? []), m]);
    for (const id of part) {
      const list = byConv.get(id) ?? [];
      if (kept.length && messages.length + list.length > maxMessages) return { messages, convIds: kept };
      kept.push(id);
      messages.push(...list);
    }
  }
  return { messages, convIds: kept };
}

export interface ArchivePreview {
  leads: number;
  messages: number;
  idleDays: number;
  /** More finished leads remain after this run (run again). */
  more: boolean;
}

export async function previewArchive(db: SupabaseClient, accountId: string, idleDays = DEFAULT_IDLE_DAYS, now = new Date()): Promise<ArchivePreview> {
  const cutoff = new Date(now.getTime() - idleDays * 86_400_000).toISOString();
  const cands = await findCandidates(db, accountId, idleDays, MAX_LEADS_PER_RUN + 1);
  const run = cands.slice(0, MAX_LEADS_PER_RUN);
  let messages = 0;
  for (let i = 0; i < run.length; i += CHUNK) {
    const { count, error } = await db
      .from('messages')
      .select('id', { count: 'exact', head: true })
      .in('conversation_id', run.slice(i, i + CHUNK).map((c) => c.conversation_id))
      .lt('created_at', cutoff);
    if (error) throw new Error(`messages count: ${error.message}`);
    messages += count ?? 0;
  }
  // One run stops at MAX_MESSAGES_PER_RUN; the rest go in the next run.
  return { leads: run.length, messages, idleDays, more: cands.length > MAX_LEADS_PER_RUN || messages > MAX_MESSAGES_PER_RUN };
}

export interface ArchiveResult extends ArchivePreview {
  archiveId: string | null;
  filePath: string | null;
  bytes: number;
}

export async function runArchive(
  db: SupabaseClient,
  args: { accountId: string; userId: string; idleDays?: number; now?: Date; maxMessages?: number },
): Promise<ArchiveResult> {
  const idleDays = args.idleDays ?? DEFAULT_IDLE_DAYS;
  const now = args.now ?? new Date();
  const cutoff = new Date(now.getTime() - idleDays * 86_400_000).toISOString();
  const cands = await findCandidates(db, args.accountId, idleDays, MAX_LEADS_PER_RUN + 1);
  const run = cands.slice(0, MAX_LEADS_PER_RUN);
  let more = cands.length > MAX_LEADS_PER_RUN;
  const empty: ArchiveResult = { leads: 0, messages: 0, idleDays, more, archiveId: null, filePath: null, bytes: 0 };
  if (!run.length) return empty;

  // 2. Snapshot: the messages that go into the file (and only these are deleted).
  const snap = await loadMessages(db, run.map((c) => c.conversation_id), cutoff, args.maxMessages ?? MAX_MESSAGES_PER_RUN);
  const messages = snap.messages;
  if (!messages.length) return empty;
  if (snap.convIds.length < run.length) more = true;

  const convIds = snap.convIds;
  const kept = new Set(convIds);
  const picked = run.filter((c) => kept.has(c.conversation_id));
  const contactIds = [...new Set(picked.map((c) => c.contact_id))];
  const convToContact = new Map(picked.map((c) => [c.conversation_id, c.contact_id]));

  const contacts = await inChunks(contactIds, async (part) => {
    const { data, error } = await db.from('contacts').select('id, name, phone, email, created_at').eq('account_id', args.accountId).in('id', part);
    if (error) throw new Error(`contacts: ${error.message}`);
    return (data ?? []) as ContactRow[];
  });
  type TagRow = { contact_id: string; tags: { name: string } | { name: string }[] | null };
  const tagRows = await inChunks(contactIds, (part) =>
    allPages<TagRow>((from, to) => db.from('contact_tags').select('contact_id, tags(name)').in('contact_id', part).order('contact_id').range(from, to), 'contact_tags'),
  );
  const tagsByContact = new Map<string, string[]>();
  for (const r of tagRows) {
    const names = (Array.isArray(r.tags) ? r.tags : r.tags ? [r.tags] : []).map((t) => t.name);
    tagsByContact.set(r.contact_id, [...(tagsByContact.get(r.contact_id) ?? []), ...names]);
  }

  // 3. File first.
  const gz = gzipSync(Buffer.from(buildArchiveCsv(contacts, tagsByContact, convToContact, messages), 'utf8'));
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const filePath = `${args.accountId}/leads-${stamp}.csv.gz`;
  const up = await db.storage.from(ARCHIVE_BUCKET).upload(filePath, gz, { contentType: 'application/gzip', upsert: false });
  if (up.error) throw new Error(`upload: ${up.error.message}`);
  const dir = filePath.slice(0, filePath.lastIndexOf('/'));
  const name = filePath.slice(filePath.lastIndexOf('/') + 1);
  const listed = await db.storage.from(ARCHIVE_BUCKET).list(dir, { search: name, limit: 1 });
  if (listed.error || !(listed.data ?? []).some((f) => f.name === name)) throw new Error('upload: file not found after upload — nothing deleted');

  // 4. Record it.
  const { data: rec, error: recErr } = await db
    .from('lead_archives')
    .insert({ account_id: args.accountId, created_by: args.userId, file_path: filePath, bytes: gz.length, leads: contactIds.length, messages: messages.length, idle_days: idleDays })
    .select('id')
    .single();
  if (recErr || !rec) throw new Error(`lead_archives: ${recErr?.message ?? 'no row'} — file kept, nothing deleted`);

  // 5. Delete exactly the archived messages, then mark the conversations.
  const ids = messages.map((m) => m.id);
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { error } = await db.from('messages').delete().in('id', ids.slice(i, i + CHUNK));
    if (error) throw new Error(`delete messages: ${error.message} (archive ${rec.id} is saved; run again to finish)`);
  }
  for (let i = 0; i < convIds.length; i += CHUNK) {
    const { error } = await db.from('conversations').update({ history_archived_at: now.toISOString() }).eq('account_id', args.accountId).in('id', convIds.slice(i, i + CHUNK));
    if (error) throw new Error(`mark conversations: ${error.message}`);
  }

  return { leads: contactIds.length, messages: messages.length, idleDays, more, archiveId: rec.id as string, filePath, bytes: gz.length };
}

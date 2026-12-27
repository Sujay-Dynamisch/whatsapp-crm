// ============================================================
// AI Agent chat history (migration 123). Server only.
//
// Every write uses the service role, so each function takes the owner and
// checks it. Saving must never break an answer: the callers treat a failure
// as "this chat is not saved" (also before migration 123 has run).
// All storage of chats is in this folder, so it can move elsewhere later.
// ============================================================

import { gunzipSync, gzipSync } from 'node:zlib';

import type { SupabaseClient } from '@supabase/supabase-js';

import { smartFilter } from '@/lib/search/smart';
import { CHAT_PAGE, TABLE_ROWS_IN_DB, type ChatMode, type ChatSummary, type SavedDraftResult, type SavedMessage } from './types';

export const CHAT_BUCKET = 'ai-chats';
const LIST_PAGE = 30;
const SEARCH_POOL = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

export interface Owner {
  accountId: string;
  userId: string;
}
export interface ChatRow {
  id: string;
  account_id: string;
  user_id: string;
  mode: ChatMode;
  title: string;
  updated_at: string;
  archive_path: string | null;
}
type StoredMessage = Omit<SavedMessage, 'seq'>;

const CHAT_COLS = 'id, account_id, user_id, mode, title, updated_at, archive_path';
const MESSAGE_COLS = 'id, seq, role, content, payload, files, reply, draft_results, handoff, created_at';

function must<T>(r: { data: T; error: { message: string } | null }, what: string): T {
  if (r.error) throw new Error(`ai chats: ${what}: ${r.error.message}`);
  return r.data;
}

/** Tables of migration 123 are not there yet. */
export const notSetUp = (e: unknown) => /ai_chat/.test(String((e as Error)?.message)) && /does not exist|schema cache|find the table/i.test(String((e as Error)?.message));

// ------------------------------------------------------------------ files
export const chatPrefix = (c: { account_id: string; id: string }) => `${c.account_id}/${c.id}`;

export async function putFile(db: SupabaseClient, path: string, value: unknown): Promise<void> {
  const { error } = await db.storage.from(CHAT_BUCKET).upload(path, gzipSync(Buffer.from(JSON.stringify(value), 'utf8')), { contentType: 'application/gzip', upsert: true });
  if (error) throw new Error(`ai chats: upload: ${error.message}`);
}

export async function readFile<T>(db: SupabaseClient, path: string): Promise<T> {
  const { data, error } = await db.storage.from(CHAT_BUCKET).download(path);
  if (error || !data) throw new Error(`ai chats: download: ${error?.message ?? 'empty'}`);
  return JSON.parse(gunzipSync(Buffer.from(await data.arrayBuffer())).toString('utf8')) as T;
}

/** Delete every file of a chat. */
export async function dropFiles(db: SupabaseClient, prefix: string): Promise<void> {
  const files = must(await db.storage.from(CHAT_BUCKET).list(prefix, { limit: 1000 }), 'list files') ?? [];
  if (files.length) must(await db.storage.from(CHAT_BUCKET).remove(files.map((f) => `${prefix}/${f.name}`)), 'remove files');
}

// ------------------------------------------------------------------ chats
/** The chat, only when it belongs to this person in this account. */
export async function ownChat(db: SupabaseClient, o: Owner, id: string): Promise<ChatRow | null> {
  if (!isUuid(id)) return null;
  const r = await db.from('ai_chats').select(CHAT_COLS).eq('id', id).eq('user_id', o.userId).eq('account_id', o.accountId).maybeSingle();
  return must(r, 'chat') as ChatRow | null;
}

export async function listChats(db: SupabaseClient, o: Owner, mode: ChatMode, opts: { before?: string | null; q?: string | null } = {}): Promise<{ chats: ChatSummary[]; hasMore: boolean }> {
  const q = opts.q?.trim();
  let query = db
    .from('ai_chats')
    .select('id, title, updated_at')
    .eq('user_id', o.userId)
    .eq('account_id', o.accountId)
    .eq('mode', mode)
    .order('updated_at', { ascending: false })
    .limit(q ? SEARCH_POOL : LIST_PAGE + 1);
  if (!q && opts.before && !Number.isNaN(Date.parse(opts.before))) query = query.lt('updated_at', opts.before);
  const rows = (must(await query, 'list') ?? []) as ChatSummary[];
  if (q) return { chats: smartFilter(rows, q, { text: (c) => [c.title] }).rows.slice(0, LIST_PAGE), hasMore: false };
  return { chats: rows.slice(0, LIST_PAGE), hasMore: rows.length > LIST_PAGE };
}

/** The newest messages (oldest first), or the ones before `before`. */
export async function readMessages(db: SupabaseClient, chat: ChatRow, before?: number | null): Promise<{ messages: SavedMessage[]; hasMore: boolean }> {
  if (chat.archive_path) await restoreChat(db, chat);
  let q = db.from('ai_chat_messages').select(MESSAGE_COLS).eq('chat_id', chat.id).order('seq', { ascending: false }).limit(CHAT_PAGE + 1);
  if (before) q = q.lt('seq', before);
  const rows = (must(await q, 'messages') ?? []) as SavedMessage[];
  return { messages: rows.slice(0, CHAT_PAGE).reverse(), hasMore: rows.length > CHAT_PAGE };
}

/** Two tabs may do this at once: messages that are there already are skipped. */
export async function putMessages(db: SupabaseClient, chatId: string, rows: object[]): Promise<void> {
  for (let i = 0; i < rows.length; i += 100) {
    must(await db.from('ai_chat_messages').upsert(rows.slice(i, i + 100).map((m) => ({ ...m, chat_id: chatId })), { onConflict: 'id', ignoreDuplicates: true }), 'restore');
  }
}

/** Bring an archived chat back from its file. The file goes with the next archive or the chat. */
export async function restoreChat(db: SupabaseClient, chat: ChatRow): Promise<void> {
  if (!chat.archive_path) return;
  const rows = await readFile<StoredMessage[]>(db, chat.archive_path);
  await putMessages(db, chat.id, rows);
  // Opened again = in use again: the 90 days start over.
  must(await db.from('ai_chats').update({ archive_path: null, updated_at: new Date().toISOString() }).eq('id', chat.id), 'restore');
  chat.archive_path = null;
}

export function chatTitle(text: string, files: { name: string }[] = []): string {
  const s = (text || files[0]?.name || '').replace(/\s+/g, ' ').trim();
  return s.length > 60 ? `${s.slice(0, 59).trimEnd()}…` : s || 'New chat';
}

export interface Question {
  chatId: string;
  messageId: string;
  text: string;
  payload: string;
  files: { name: string; kind: string | null }[];
}

/** The `chat` part of a question from the screen; null when it isn't one. */
export function parseQuestion(raw: unknown, payload: string): Question | null {
  const c = raw as { id?: unknown; messageId?: unknown; text?: unknown; files?: unknown } | null;
  if (!c || !isUuid(c.id) || !isUuid(c.messageId)) return null;
  return {
    chatId: c.id,
    messageId: c.messageId,
    text: typeof c.text === 'string' ? c.text.slice(0, 30_000) : '',
    payload,
    files: (Array.isArray(c.files) ? c.files : [])
      .slice(0, 10)
      .map((f) => ({ name: String(f?.name ?? 'file').slice(0, 200), kind: typeof f?.kind === 'string' ? f.kind.slice(0, 20) : null })),
  };
}

/** Save the question before the AI is asked, so a crash can't lose it. Null: not saved. */
export async function saveQuestion(db: SupabaseClient, o: Owner, mode: ChatMode, q: Question): Promise<ChatRow | null> {
  try {
    let chat = await ownChat(db, o, q.chatId);
    if (chat && chat.mode !== mode) return null;
    if (chat?.archive_path) await restoreChat(db, chat);
    // Someone else's id: the insert fails on the primary key and nothing is saved.
    chat ??= must(
      await db.from('ai_chats').insert({ id: q.chatId, account_id: o.accountId, user_id: o.userId, mode, title: chatTitle(q.text, q.files) }).select(CHAT_COLS).single(),
      'new chat',
    ) as ChatRow;
    // First, so the nightly archive leaves this chat alone.
    must(await db.from('ai_chats').update({ updated_at: new Date().toISOString() }).eq('id', chat.id), 'touch');
    must(
      await db.from('ai_chat_messages').insert({ id: q.messageId, chat_id: chat.id, role: 'user', content: q.text, payload: q.payload, files: q.files.length ? q.files : null }),
      'question',
    );
    return chat;
  } catch (e) {
    if (!notSetUp(e)) console.error('[ai chats] question not saved:', (e as Error).message);
    return null;
  }
}

/** The AI failed: take the question back (and the chat, when it was its first). */
export async function dropQuestion(db: SupabaseClient, chat: ChatRow, messageId: string): Promise<void> {
  try {
    must(await db.from('ai_chat_messages').delete().eq('id', messageId).eq('chat_id', chat.id), 'drop question');
    const left = must(await db.from('ai_chat_messages').select('id').eq('chat_id', chat.id).limit(1), 'left');
    if (!left?.length) must(await db.from('ai_chats').delete().eq('id', chat.id), 'drop chat');
  } catch (e) {
    console.error('[ai chats]', (e as Error).message);
  }
}

interface Table {
  rows: unknown[];
  total: number;
  /** Rows in the file, when only the first ones are here. */
  saved?: number;
}

/** Save an answer. Returns its id, or null when it could not be saved. */
export async function saveAnswer(
  db: SupabaseClient,
  chat: ChatRow,
  a: { content: string; payload: string; reply?: object | null; handoff?: boolean },
): Promise<string | null> {
  const id = crypto.randomUUID();
  const uploaded: string[] = [];
  try {
    let reply = (a.reply ?? null) as { tables?: Table[] } | null;
    if (reply?.tables?.some((t) => t.rows.length > TABLE_ROWS_IN_DB)) {
      const tables = await Promise.all(
        reply.tables.map(async (t, i) => {
          if (t.rows.length <= TABLE_ROWS_IN_DB) return t;
          const short = { ...t, rows: t.rows.slice(0, TABLE_ROWS_IN_DB) };
          try {
            await putFile(db, tablePath(chat, id, i), t.rows);
            uploaded.push(tablePath(chat, id, i));
            return { ...short, saved: t.rows.length };
          } catch (e) {
            console.error('[ai chats] long table not saved:', (e as Error).message);
            return short;
          }
        }),
      );
      reply = { ...reply, tables };
    }
    must(await db.from('ai_chat_messages').insert({ id, chat_id: chat.id, role: 'assistant', content: a.content, payload: a.payload, reply, handoff: !!a.handoff }), 'answer');
    must(await db.from('ai_chats').update({ updated_at: new Date().toISOString() }).eq('id', chat.id), 'touch');
    return id;
  } catch (e) {
    // Also when the chat was deleted meanwhile: leave no file behind.
    if (uploaded.length) await db.storage.from(CHAT_BUCKET).remove(uploaded).catch(() => null);
    console.error('[ai chats] answer not saved:', (e as Error).message);
    return null;
  }
}

export const tablePath = (chat: { account_id: string; id: string }, messageId: string, index: number) => `${chatPrefix(chat)}/table-${messageId}-${index}.json.gz`;

const DRAFT_STATES = ['sending', 'sent', 'unknown', 'cancelled'];

/** What happened to a message card, so it is never offered again as "not sent". */
export async function saveDraftResult(db: SupabaseClient, chat: ChatRow, messageId: string, index: number, raw: unknown): Promise<boolean> {
  if (!isUuid(messageId) || !Number.isInteger(index) || index < 0 || index > 20) return false;
  const r = raw as Partial<SavedDraftResult> | null;
  if (r && !DRAFT_STATES.includes(String(r.state))) return false;
  const row = must(await db.from('ai_chat_messages').select('draft_results').eq('id', messageId).eq('chat_id', chat.id).maybeSingle(), 'card') as { draft_results: SavedMessage['draft_results'] } | null;
  if (!row) return false;
  const next = { ...row.draft_results };
  if (r) {
    const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);
    next[index] = { state: r.state as SavedDraftResult['state'], who: str(r.who, 200), text: str(r.text, 4096), conversationId: isUuid(r.conversationId) ? r.conversationId : undefined };
  } else delete next[index];
  must(await db.from('ai_chat_messages').update({ draft_results: next }).eq('id', messageId).eq('chat_id', chat.id), 'card');
  return true;
}

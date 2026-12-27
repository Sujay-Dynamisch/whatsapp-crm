// ============================================================
// Keeps the AI chat tables small. Nightly, from the automations cron:
//   1. files of deleted chats are removed
//   2. chats unused for 90 days → one .json.gz file, messages deleted
//   3. chats unused for 1 year → deleted, with their files
// Small batches; the next run goes on where this one stopped.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import { fetchAll } from '@/lib/supabase/fetch-all';
import { chatPrefix, dropFiles, notSetUp, putFile, putMessages, readFile, type ChatRow } from './store';

export const ARCHIVE_AFTER_DAYS = 90;
export const DELETE_AFTER_DAYS = 365;
const BATCH = 25;
const DAY = 864e5;

/** 03:00-03:59 IST, every fifth minute. */
export function isHousekeepingTime(now: Date): boolean {
  const ist = new Date(now.getTime() + 330 * 60_000);
  return ist.getUTCHours() === 3 && ist.getUTCMinutes() % 5 === 0;
}

export async function tidyChats(db: SupabaseClient, now = new Date()): Promise<{ archived: number; deleted: number; cleaned: number }> {
  const done = { archived: 0, deleted: 0, cleaned: 0 };
  const ago = (days: number) => new Date(now.getTime() - days * DAY).toISOString();
  const check = <T>(r: { data: T; error: { message: string } | null }) => {
    if (r.error) throw new Error(`ai_chat tidy: ${r.error.message}`);
    return r.data;
  };
  try {
    const old = (check(await db.from('ai_chats').select('id').lt('updated_at', ago(DELETE_AFTER_DAYS)).limit(BATCH)) ?? []) as { id: string }[];
    if (old.length) check(await db.from('ai_chats').delete().in('id', old.map((c) => c.id)).lt('updated_at', ago(DELETE_AFTER_DAYS)));
    done.deleted = old.length;

    const idle = (check(
      await db.from('ai_chats').select('id, account_id, user_id, mode, title, updated_at, archive_path').is('archive_path', null).lt('updated_at', ago(ARCHIVE_AFTER_DAYS)).order('updated_at').limit(BATCH),
    ) ?? []) as ChatRow[];
    for (const chat of idle) {
      const read = await fetchAll<Record<string, unknown>>((lo, hi) =>
        db.from('ai_chat_messages').select('id, seq, role, content, payload, files, reply, draft_results, handoff, created_at').eq('chat_id', chat.id).order('seq').range(lo, hi),
      );
      const lastSeq = (read[read.length - 1]?.seq as number | undefined) ?? 0;
      const rows = read.map((m) => Object.fromEntries(Object.entries(m).filter(([k]) => k !== 'seq')));
      const path = `${chatPrefix(chat)}/archive.json.gz`;
      await putFile(db, path, rows);
      // Nothing is deleted before the file can be read back complete.
      if ((await readFile<unknown[]>(db, path)).length !== rows.length) throw new Error('ai_chat tidy: archive file is incomplete');
      // Used again since the look-up? Then leave it.
      const marked = check(await db.from('ai_chats').update({ archive_path: path }).eq('id', chat.id).eq('updated_at', chat.updated_at).select('id')) as { id: string }[] | null;
      if (!marked?.length) continue;
      // Only what is in the file: a message sent this very moment stays.
      check(await db.from('ai_chat_messages').delete().eq('chat_id', chat.id).lte('seq', lastSeq));
      // Opened in that very moment: the delete took what was just restored, so put it back.
      const after = check(await db.from('ai_chats').select('archive_path').eq('id', chat.id).maybeSingle()) as { archive_path: string | null } | null;
      if (after && !after.archive_path) {
        await putMessages(db, chat.id, rows);
        continue;
      }
      done.archived++;
    }

    const trash = (check(await db.from('ai_chat_trash').select('prefix').order('deleted_at').limit(BATCH)) ?? []) as { prefix: string }[];
    for (const t of trash) {
      await dropFiles(db, t.prefix);
      check(await db.from('ai_chat_trash').delete().eq('prefix', t.prefix));
      done.cleaned++;
    }
  } catch (e) {
    if (!notSetUp(e)) console.error('[ai chats] tidy:', (e as Error).message);
  }
  return done;
}

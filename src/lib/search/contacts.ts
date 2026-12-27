// ============================================================
// The smart search (./smart.ts) for lists read page by page from the
// database: contacts, and tables that belong to a contact.
//
//   const s = await resolveContactSearch(db, accountId, text);
//   q = applyContactSearch(db.from('contacts').select(`*${tagEmbed(s)}`), s);
//   q = applyContactSearch(db.from(t).select(`id, ${contactEmbed(s, 'name, phone')}`), s, true);
//
// The answer depends only on the contacts the viewer may see (RLS), never on
// the page or tab, so "Load more" keeps the same search.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import { closeNames, matchTag } from '@/lib/ai/assistant/fuzzy';
import { contactSearchFilter, sanitizeContactSearch } from '@/lib/contacts/search-filter';
import { fetchAll } from '@/lib/supabase/fetch-all';
import { closePhone, typedPhone, type SearchNote } from './smart';

/** Close matches shown at most (their ids travel in the URL). */
const MAX_SIMILAR = 100;
const MAX_WORDS = 6;

export type ContactSearch =
  /** One condition per word; a contact must meet them all. */
  | { kind: 'text'; all: string[] }
  | { kind: 'similar'; ids: string[] }
  | { kind: 'tag'; id: string; name: string };

/** One condition per typed word. Empty: nothing to search for. */
export function wordConditions(raw: string, includeEmail = false): string[] {
  const phone = typedPhone(raw);
  const words = phone ? [phone] : sanitizeContactSearch(raw).split(/\s+/).slice(0, MAX_WORDS);
  return words.map((w) => contactSearchFilter(w, { includeEmail })).filter((c): c is string => !!c);
}

/** Database patterns that catch one typing mistake anywhere in the word (checked properly afterwards). */
export function typoPatterns(word: string): string[] {
  const out = new Set<string>();
  for (let i = 0; i < word.length; i++) {
    out.add(`${word.slice(0, i)}*${word.slice(i + 1)}`);
    if (i) out.add(`${word.slice(0, i - 1)}${word[i]}${word[i - 1]}${word.slice(i + 1)}`);
  }
  return [...out];
}

function namePatterns(word: string): string[] {
  if (word.length < 3) return [word];
  const out = typoPatterns(word);
  // Same consonants, other vowels: purvee / purvi, vikash / vikas.
  const bones = word.replace(/[aeiouyh]+/g, '*').replace(/[vw]/g, '*').replace(/([a-z])\1/g, '$1*').replace(/\*+/g, '*');
  if (bones.replace(/\*/g, '').length >= 3) out.push(bones);
  return out;
}

export async function resolveContactSearch(
  db: SupabaseClient,
  accountId: string,
  raw: string,
  { includeEmail = false }: { includeEmail?: boolean } = {},
): Promise<ContactSearch | null> {
  const all = wordConditions(raw, includeEmail);
  if (!all.length) return null;
  const text: ContactSearch = { kind: 'text', all };

  const found = await applyContactSearch(db.from('contacts').select('id').eq('account_id', accountId), text).limit(1);
  // A failed look-up is not "nobody": let the list itself report the error.
  if (found.error || found.data.length) return text;

  if (/\p{L}{3}/u.test(raw)) {
    const { data: tags } = await db.from('tags').select('id, name').eq('account_id', accountId);
    const hit = matchTag(raw, (tags ?? []) as { id: string; name: string }[]);
    if (hit.length === 1) return { kind: 'tag', id: hit[0].id, name: hit[0].name };
  }

  const ids = await similarContacts(db, accountId, raw).catch(() => [] as string[]);
  return ids.length ? { kind: 'similar', ids } : text;
}

async function similarContacts(db: SupabaseClient, accountId: string, raw: string): Promise<string[]> {
  type Row = { id: string; name: string | null; phone: string | null };
  const read = (all: string[]) =>
    fetchAll<Row>(
      (lo, hi) =>
        applyContactSearch(db.from('contacts').select('id, name, phone').eq('account_id', accountId), { kind: 'text', all })
          .order('id')
          .range(lo, hi),
      5000,
    );

  const phone = typedPhone(raw);
  if (phone) {
    if (phone.length < 9) return [];
    const rows = await read([typoPatterns(phone).map((p) => `phone.ilike.*${p}*`).join(',')]);
    return rows.filter((r) => closePhone(raw, r.phone)).slice(0, MAX_SIMILAR).map((r) => r.id);
  }

  const words = raw.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1).slice(0, MAX_WORDS);
  if (!words.some((w) => w.length > 2)) return [];
  const rows = await read(words.map((w) => namePatterns(w).map((p) => `name.ilike.*${p}*`).join(',')));
  return closeNames(raw, rows, MAX_SIMILAR).map((r) => r.id);
}

interface Filterable {
  or(filters: string, options?: { referencedTable?: string }): Filterable;
  in(column: string, values: string[]): Filterable;
  eq(column: string, value: string): Filterable;
}

/** Narrow a query. `related`: the table has a contact_id and embeds the contact (contactEmbed). */
export function applyContactSearch<Q>(query: Q, s: ContactSearch | null, related = false): Q {
  if (!s) return query;
  let q = query as unknown as Filterable;
  if (s.kind === 'text') for (const c of s.all) q = related ? q.or(c, { referencedTable: 'contacts' }) : q.or(c);
  else if (s.kind === 'similar') q = q.in(related ? 'contact_id' : 'id', s.ids);
  else q = q.eq(related ? 'contacts.contact_tags.tag_id' : 'searched_tag.tag_id', s.id);
  return q as unknown as Q;
}

/** Embeds the contact in the select of a table with contact_id. */
export function contactEmbed(s: ContactSearch | null, columns: string): string {
  return `contacts${s ? '!inner' : ''}(${columns}${s?.kind === 'tag' ? ', contact_tags!inner(tag_id)' : ''})`;
}

/** To add to the select of the contacts table itself. */
export function tagEmbed(s: ContactSearch | null): string {
  return s?.kind === 'tag' ? ', searched_tag:contact_tags!inner(tag_id)' : '';
}

export function searchNote(s: ContactSearch | null): SearchNote {
  return s?.kind === 'similar' ? { kind: 'similar' } : s?.kind === 'tag' ? { kind: 'tag', tag: s.name } : null;
}

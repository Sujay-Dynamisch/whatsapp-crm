// ============================================================
// One search for every list in the CRM (pure, works in the browser too).
//
//   1. what was typed: every word, in any order, in any of the fields;
//      numbers however they are written (+91 98765 43210, 098765-43210)
//   2. nothing found → a tag with that name ("not on whatsap")
//   3. nothing found → names that look or sound alike, numbers one digit off
//
// Steps 2 and 3 only run when step 1 is empty, so an exact search never
// changes. The note tells the page to say so. Database lists: ./contacts.ts.
// ============================================================

import { closeNames, distance, matchTag } from '@/lib/ai/assistant/fuzzy';

export type SearchNote = { kind: 'similar' } | { kind: 'tag'; tag: string } | null;

const PHONE_LIKE = /^[\d\s+\-().]+$/;
const digitsOf = (s: string) => s.replace(/\D/g, '');

const plain = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** The digits to look for when the text is a phone number, without 0 / +91 in front of a full number. */
export function typedPhone(raw: string): string | null {
  const term = raw.trim();
  if (!PHONE_LIKE.test(term)) return null;
  const digits = digitsOf(term).replace(/^0+/, '');
  if (digits.length < 3) return null;
  return digits.length > 10 ? digits.slice(-10) : digits;
}

/** A full number with one wrong, missing, extra or swapped digit. */
export function closePhone(raw: string, phone: string | null | undefined): boolean {
  if (!PHONE_LIKE.test(raw.trim())) return false;
  const digits = digitsOf(raw).replace(/^0+/, '');
  const tail = digitsOf(phone ?? '').slice(-10);
  if (digits.length < 9 || tail.length < 9) return false;
  return Math.min(distance(digits, tail), distance(digits.slice(-10), tail)) <= 1;
}

export interface SearchFields<T> {
  /** Everything a word may be found in. */
  text: (row: T) => (string | null | undefined)[];
  phone?: (row: T) => string | null | undefined;
  tags?: (row: T) => { id: string; name: string }[];
  /** What a misspelled word is compared with. Default: all of `text`. */
  names?: (row: T) => (string | null | undefined)[];
}

/** The rows that fit the search, in their own order. */
export function smartFilter<T>(rows: T[], query: string, f: SearchFields<T>): { rows: T[]; note: SearchNote } {
  const words = plain(query).split(/\s+/).filter(Boolean);
  if (!words.length) return { rows, note: null };

  const phone = typedPhone(query);
  const exact = rows.filter((r) => {
    const number = digitsOf(f.phone?.(r) ?? '');
    if (phone && number.includes(phone)) return true;
    const hay = plain(f.text(r).filter(Boolean).join('\n'));
    return words.every((w) => hay.includes(w) || (/^\d{3,}$/.test(w) && number.includes(w)));
  });
  if (exact.length) return { rows: exact, note: null };

  if (f.tags && /\p{L}{3}/u.test(query)) {
    const all = new Map(rows.flatMap((r) => f.tags!(r)).map((t) => [t.id, t]));
    const hit = matchTag(query, [...all.values()]);
    if (hit.length === 1) return { rows: rows.filter((r) => f.tags!(r).some((t) => t.id === hit[0].id)), note: { kind: 'tag', tag: hit[0].name } };
  }

  const near = f.phone ? rows.filter((r) => closePhone(query, f.phone!(r))) : [];
  if (near.length) return { rows: near, note: { kind: 'similar' } };

  const like = new Set(
    closeNames(
      query,
      rows.map((r) => ({ name: (f.names ?? f.text)(r).filter(Boolean).join(' '), r })),
      rows.length,
    ).map((x) => x.r),
  );
  return { rows: rows.filter((r) => like.has(r)), note: like.size ? { kind: 'similar' } : null };
}

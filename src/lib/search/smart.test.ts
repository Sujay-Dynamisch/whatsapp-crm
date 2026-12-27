import { describe, expect, it } from 'vitest';

import { applyContactSearch, contactEmbed, resolveContactSearch, searchNote, tagEmbed, wordConditions } from './contacts';
import { closePhone, smartFilter, typedPhone } from './smart';

const T1 = { id: 't1', name: 'not_on_whatsapp' };
const T2 = { id: 't2', name: 'paid' };
const people = [
  { name: 'Neha Shah', phone: '919876543210', msg: 'Need the brochure', tags: [T1] },
  { name: 'Purvi Doshi', phone: '919812345678', msg: 'ok', tags: [T2] },
  { name: 'José Núñez', phone: '917700112233', msg: '', tags: [] },
  { name: null, phone: '918888877777', msg: 'Hello', tags: [] },
];
const find = (q: string) => {
  const r = smartFilter(people, q, { text: (p) => [p.name, p.msg], phone: (p) => p.phone, tags: (p) => p.tags, names: (p) => [p.name] });
  return { names: r.rows.map((p) => p.name ?? p.phone), note: r.note };
};

describe('smartFilter', () => {
  it('returns everything for an empty search', () => {
    expect(find('  ').names).toHaveLength(4);
  });
  it('finds words in any order and in any field, without a note', () => {
    expect(find('shah neha')).toEqual({ names: ['Neha Shah'], note: null });
    expect(find('neha brochure').names).toEqual(['Neha Shah']);
    expect(find('jose nunez').names).toEqual(['José Núñez']);
  });
  it('finds a number however it is written', () => {
    for (const q of ['+91 98765 43210', '098765-43210', '98765', '9876543210', '(98765) 43210']) expect(find(q).names, q).toEqual(['Neha Shah']);
    expect(find('neha 98765').names).toEqual(['Neha Shah']);
  });
  it('falls back to a tag, then to names that look or sound alike', () => {
    expect(find('not on whatsap')).toEqual({ names: ['Neha Shah'], note: { kind: 'tag', tag: 'not_on_whatsapp' } });
    for (const q of ['nehaa', 'nhea', 'neha shha']) expect(find(q), q).toEqual({ names: ['Neha Shah'], note: { kind: 'similar' } });
    expect(find('purvee').names).toEqual(['Purvi Doshi']);
  });
  it('finds a number with one wrong digit, not two', () => {
    expect(find('9876543211')).toEqual({ names: ['Neha Shah'], note: { kind: 'similar' } });
    expect(find('9876543299').names).toEqual([]);
  });
  it('says nobody when nothing is close', () => {
    expect(find('zzqx')).toEqual({ names: [], note: null });
  });
});

describe('phone helpers', () => {
  it('drops 0 and +91 in front of a full number only', () => {
    expect(typedPhone('+91 98765 43210')).toBe('9876543210');
    expect(typedPhone('09876')).toBe('9876');
    expect(typedPhone('neha')).toBeNull();
    expect(typedPhone('12')).toBeNull();
  });
  it('allows one missing, extra or swapped digit', () => {
    for (const q of ['987654321', '98765432110', '9876534210']) expect(closePhone(q, '919876543210'), q).toBe(true);
    expect(closePhone('98765', '919876543210')).toBe(false);
  });
});

// ------------------------------------------------------------ database lists
type Call = [string, ...unknown[]];
function fakeDb(tables: Record<string, unknown[][]>, calls: Call[] = []) {
  return {
    from(table: string) {
      const rows = tables[table].shift() ?? [];
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'or', 'in', 'order', 'range', 'limit']) q[m] = (...a: unknown[]) => (calls.push([m, ...a]), q);
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(ok);
      return q;
    },
  } as never;
}

describe('resolveContactSearch', () => {
  it('asks for every word separately', () => {
    expect(wordConditions('shah, neha')).toEqual(['name.ilike.*shah*', 'name.ilike.*neha*']);
    expect(wordConditions('+91 98765 43210')).toEqual(['name.ilike.*9876543210*,phone.ilike.*9876543210*']);
    expect(wordConditions(' ,() ')).toEqual([]);
  });
  it('keeps the plain search when somebody matches', async () => {
    const s = await resolveContactSearch(fakeDb({ contacts: [[{ id: 'a' }]] }), 'acc', 'neha');
    expect(s).toEqual({ kind: 'text', all: ['name.ilike.*neha*'] });
    expect(searchNote(s)).toBeNull();
  });
  it('uses a tag when no contact has that name', async () => {
    const s = await resolveContactSearch(fakeDb({ contacts: [[]], tags: [[T1, T2]] }), 'acc', 'not on whatsap');
    expect(s).toEqual({ kind: 'tag', id: 't1', name: 'not_on_whatsapp' });
    expect(contactEmbed(s, 'name, phone')).toBe('contacts!inner(name, phone, contact_tags!inner(tag_id))');
    expect(tagEmbed(s)).toContain('searched_tag:contact_tags!inner');
  });
  it('uses close names, checked again after the database', async () => {
    const rows = [{ id: 'a', name: 'Neha Shah', phone: '1' }, { id: 'b', name: 'Mahesh', phone: '2' }];
    const s = await resolveContactSearch(fakeDb({ contacts: [[], rows], tags: [[T2]] }), 'acc', 'nehaa');
    expect(s).toEqual({ kind: 'similar', ids: ['a'] });
  });
  it('shows an empty list when nothing is close', async () => {
    const s = await resolveContactSearch(fakeDb({ contacts: [[], []], tags: [[]] }), 'acc', 'zzqx');
    expect(s).toEqual({ kind: 'text', all: ['name.ilike.*zzqx*'] });
  });
  it('filters a related table through the contact', () => {
    const calls: Call[] = [];
    const db = fakeDb({ x: [[], [], []] }, calls) as { from: (t: string) => unknown };
    applyContactSearch(db.from('x'), { kind: 'text', all: ['a', 'b'] }, true);
    applyContactSearch(db.from('x'), { kind: 'similar', ids: ['1'] }, true);
    applyContactSearch(db.from('x'), { kind: 'tag', id: 't', name: 'n' }, true);
    expect(calls).toEqual([
      ['or', 'a', { referencedTable: 'contacts' }],
      ['or', 'b', { referencedTable: 'contacts' }],
      ['in', 'contact_id', ['1']],
      ['eq', 'contacts.contact_tags.tag_id', 't'],
    ]);
  });
});

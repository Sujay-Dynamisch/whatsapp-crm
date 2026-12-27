// ============================================================
// AI Assistant (Agents → Playground → Assistant): read-only data tools.
//
// The model never writes SQL. It picks one of these fixed tools with a few
// simple arguments; each one reads only the caller's own account and
// returns a table (shown with CSV / PDF download) or a few numbers.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import { paymentStatus } from '@/lib/payments/status';
import { PAYMENT_SCREENSHOT_TAG } from '@/lib/payments/screenshot';
import { fetchAll, fetchByIds } from '@/lib/supabase/fetch-all';

import { closeNames, matchName, matchStatus, matchTag, parseDay } from './fuzzy';

export type Cell = string | number | null;
export interface DataTable {
  title: string;
  columns: { key: string; label: string }[];
  rows: Record<string, Cell>[];
  /** Matches before the row limit. */
  total: number;
}
export interface Stat {
  label: string;
  value: string;
  hint?: string;
}
export interface ToolResult {
  table?: DataTable;
  stats?: Stat[];
  /** What the tool understood or could not do ("not on whatsapp" → tag not_on_whatsapp). */
  note?: string;
}
export interface ToolCall {
  tool: string;
  args?: Record<string, unknown>;
}

export class ToolInputError extends Error {}

export const MAX_ROWS = 5000;
const DEFAULT_ROWS = 500;

export const TOOL_DOCS = `
Words don't have to be exact: tag names, caller names, statuses and lead names are matched even when misspelled.
- "leads": list leads. args (all optional): caller (a caller's name, or "unassigned"), tags (list of tag names the lead must have), any_tag (list: at least one of them), without_tags (list the lead must NOT have), status ("new" = not called yet, "called" = spoke to them, "no_answer" = didn't pick up, "done" = call finished), priority (true), min_no_answer (number), from / to (YYYY-MM-DD, when the lead came in), search (name or phone), limit (default 500, max 5000), order ("newest" | "oldest").
- "tags": every tag with how many leads have it. Use it for "how many ... " by tag, or when you are not sure which tag fits. args: caller.
- "lead_details": everything about ONE lead: caller, tags, call status and notes, payments and balance, last messages. args: search (name or phone).
- "callers": one row per caller: open leads, not called yet, spoke to them, didn't pick up, priority, paid. args: from / to (YYYY-MM-DD, for the paid count).
- "payments": everyone in Payments with price, received, balance. args: status ("paid" = any money received, "part_paid" = still owes a balance, "pending" = got the link but not paid, "receipt" = sent a payment receipt nobody recorded yet, "closed" = not proceeding, "all"; default "paid"), from / to (YYYY-MM-DD: paid date, or link / receipt date for the others), caller (name or "unassigned"), limit.
- "broadcasts": broadcast results (sent, delivered, read, replied, failed). args: from / to (YYYY-MM-DD, created), limit.
- "summary": headline numbers: total leads, new leads, paid, revenue, not called yet. args: from / to (YYYY-MM-DD; default this month).`.trim();

// ---------- helpers ----------

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** "YYYY-MM-DD" in the admin's time zone → ISO instant (start of that day, or of the next day). */
export function dayBound(d: unknown, tzOffsetMin: number, next = false): string | undefined {
  const s = str(d);
  if (!s) return undefined;
  const day = parseDay(s, tzOffsetMin);
  if (!day) throw new ToolInputError(`"${s}" is not a date (use YYYY-MM-DD)`);
  const utcMidnight = Date.parse(`${day}T00:00:00Z`);
  // getTimezoneOffset(): minutes to ADD to local time to get UTC (IST = -330).
  return new Date(utcMidnight + tzOffsetMin * 60_000 + (next ? 86_400_000 : 0)).toISOString();
}

/** from / to of a tool call; the wrong way round is swapped. */
function dayRange(a: Record<string, unknown>, tz: number): { from?: string; to?: string } {
  const [x, y] = [dayBound(a.from, tz), dayBound(a.to, tz)];
  const flip = Boolean(x && y && x > y);
  return { from: dayBound(flip ? a.to : a.from, tz), to: dayBound(flip ? a.from : a.to, tz, true) };
}

export function rowLimit(v: unknown): number {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_ROWS) : DEFAULT_ROWS;
}

const STATUS_LABEL: Record<string, string> = { new: 'Not called yet', called: 'Spoke to them', no_answer: "Didn't pick up", done: 'Done' };

function fmtDate(iso: string | null | undefined, tzOffsetMin: number): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return new Date(t - tzOffsetMin * 60_000).toISOString().slice(0, 10);
}

export interface Ctx {
  db: SupabaseClient;
  accountId: string;
  tzOffsetMin: number;
  /** Set for a scoped caller: every tool only sees this caller's own leads. */
  callerId?: string;
}

/** A scoped caller always gets their own id; asking for someone else is refused. */
function scopedCaller(ctx: Ctx, asked: string | null | undefined): string | null | undefined {
  if (!ctx.callerId) return asked;
  if (asked !== undefined && asked !== ctx.callerId) throw new ToolInputError('You can only see your own leads');
  return ctx.callerId;
}

/** Caller (member) names of the account, by user id. */
export async function memberNames(ctx: Ctx): Promise<Map<string, string>> {
  const { data } = await ctx.db.from('profiles').select('user_id, full_name, email').eq('account_id', ctx.accountId);
  return new Map((data ?? []).map((p) => [p.user_id as string, ((p.full_name as string | null) || (p.email as string | null) || 'Member').trim()]));
}

function resolveCaller(name: string, names: Map<string, string>): string | null {
  if (/^(un-?assigned|no caller|none|nobody)$/i.test(name.trim())) return null;
  const hits = matchName(name, [...names].map(([id, n]) => ({ id, name: n })));
  if (hits.length === 0) throw new ToolInputError(`No caller named "${name}". Callers: ${[...names.values()].join(', ')}`);
  if (hits.length > 1) throw new ToolInputError(`More than one caller matches "${name}": ${hits.map((h) => h.name).join(', ')}`);
  return hits[0].id;
}

async function accountTags(ctx: Ctx): Promise<{ id: string; name: string }[]> {
  const { data, error } = await ctx.db.from('tags').select('id, name').eq('account_id', ctx.accountId).order('name');
  if (error) throw new Error(error.message);
  return (data ?? []) as { id: string; name: string }[];
}
export const tagNames = async (ctx: Ctx) => (await accountTags(ctx)).map((t) => t.name);

function resolveTag(asked: string, tags: { id: string; name: string }[]) {
  const hits = matchTag(asked, tags);
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) throw new ToolInputError(`"${asked}" could be one of these tags: ${hits.map((t) => t.name).join(', ')}`);
  throw new ToolInputError(`No tag like "${asked}". Tags in this account: ${tags.map((t) => t.name).join(', ') || 'none'}`);
}

/** Everyone carrying a tag (the tag belongs to this account). */
async function taggedWith(ctx: Ctx, tagId: string): Promise<Map<string, string>> {
  const rows = await fetchAll<{ contact_id: string; created_at: string }>((lo, hi) =>
    ctx.db.from('contact_tags').select('contact_id, created_at').eq('tag_id', tagId).order('contact_id').range(lo, hi),
  );
  return new Map(rows.map((r) => [r.contact_id, r.created_at]));
}

const words = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).map(str).filter((x): x is string => !!x);

async function tagsOf(ctx: Ctx, contactIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!contactIds.length) return out;
  const tagName = new Map((await accountTags(ctx)).map((t) => [t.id, t.name]));
  const rows = await fetchByIds<{ contact_id: string; tag_id: string }>(contactIds, (ids) =>
    ctx.db.from('contact_tags').select('contact_id, tag_id').in('contact_id', ids),
  );
  for (const r of rows) {
    const n = tagName.get(r.tag_id);
    if (n) out.set(r.contact_id, [...(out.get(r.contact_id) ?? []), n]);
  }
  return out;
}

type ContactRow = { id: string; name: string | null; phone: string | null; created_at: string | null; assigned_caller_id: string | null };
const CONTACT_COLS = 'id, name, phone, created_at, assigned_caller_id';

async function contactsById(ctx: Ctx, ids: string[]): Promise<Map<string, ContactRow>> {
  const rows = await fetchByIds<ContactRow>(ids, (part) => ctx.db.from('contacts').select(CONTACT_COLS).eq('account_id', ctx.accountId).in('id', part));
  return new Map(rows.map((c) => [c.id, c]));
}

/** Leads whose name is spelled like `search` ("Sandip" → "Sandeep"), best first. A scoped caller's own leads only. */
export async function similarLeads(ctx: Ctx, search: string, max = 6): Promise<ContactRow[]> {
  if (/\d{4}/.test(search)) return [];
  const rows = await fetchAll<ContactRow>((lo, hi) => {
    let q = ctx.db.from('contacts').select(CONTACT_COLS).eq('account_id', ctx.accountId);
    if (ctx.callerId) q = q.eq('assigned_caller_id', ctx.callerId);
    return q.order('id').range(lo, hi);
  }, 50_000);
  return closeNames(search, rows, max);
}

// ---------- tools ----------

async function leads(ctx: Ctx, a: Record<string, unknown>): Promise<ToolResult> {
  const names = await memberNames(ctx);
  const callerName = str(a.caller);
  const caller = scopedCaller(ctx, callerName === undefined ? undefined : resolveCaller(callerName, names));
  const statusAsked = str(a.status);
  const status = statusAsked ? matchStatus(statusAsked) : undefined;
  if (status === null) throw new ToolInputError(`Unknown status "${statusAsked}". Use new, called, no_answer or done`);
  const priority = a.priority === true || a.priority === 'true';
  const minNoAnswer = Math.max(0, Math.floor(Number(a.min_no_answer) || 0));
  const { from, to } = dayRange(a, ctx.tzOffsetMin);
  const search = str(a.search)?.replace(/[,()%*"\\]/g, ' ').trim();
  const limit = rowLimit(a.limit);
  const newest = a.order !== 'oldest';
  const notes: string[] = [];

  // Tags first: they name exactly who can be in the list.
  const [all, any, none] = [[...words(a.tag), ...words(a.tags)], words(a.any_tag), words(a.without_tags)];
  const known = all.length || any.length || none.length ? await accountTags(ctx) : [];
  const pick = (xs: string[]) =>
    xs.map((x) => {
      const t = resolveTag(x, known);
      if (t.name.toLowerCase() !== x.toLowerCase()) notes.push(`Understood "${x}" as the tag ${t.name}`);
      return t;
    });
  const [allT, anyT, noneT] = [pick(all), pick(any), pick(none)];
  const [allSets, anySets, noneSets] = await Promise.all([allT, anyT, noneT].map((ts) => Promise.all(ts.map((t) => taggedWith(ctx, t.id)))));
  const tagOk = (id: string) => allSets.every((s) => s.has(id)) && (!anySets.length || anySets.some((s) => s.has(id))) && !noneSets.some((s) => s.has(id));

  // Latest open call request per lead (status / priority / no-answer count).
  type Req = { contact_id: string; status: string; priority: string | null; no_answer_count: number | null; requested_at: string };
  const req = new Map<string, Req>();
  const byRequest = Boolean(status || priority || minNoAnswer);
  let contacts: Map<string, ContactRow>;

  if (byRequest) {
    const rows = await fetchAll<Req & { assigned_caller_id: string | null }>((lo, hi) => {
      let q = ctx.db
        .from('callback_requests')
        .select('contact_id, status, priority, no_answer_count, requested_at, assigned_caller_id')
        .eq('account_id', ctx.accountId);
      q = status ? q.eq('status', status) : q.neq('status', 'done');
      if (priority) q = q.eq('priority', 'high');
      if (minNoAnswer) q = q.gte('no_answer_count', minNoAnswer);
      return q.order('id').range(lo, hi);
    }, 50_000);
    for (const r of rows) {
      const prev = req.get(r.contact_id);
      if (!prev || r.requested_at > prev.requested_at) req.set(r.contact_id, r);
    }
    contacts = await contactsById(ctx, [...req.keys()].filter(tagOk));
  } else if (allSets.length || anySets.length) {
    const ids = new Set((allSets.length ? allSets.slice(0, 1) : anySets).flatMap((s) => [...s.keys()]));
    contacts = await contactsById(ctx, [...ids].filter(tagOk));
  } else {
    const rows = await fetchAll<ContactRow>((lo, hi) => {
      let q = ctx.db.from('contacts').select(CONTACT_COLS).eq('account_id', ctx.accountId);
      if (caller !== undefined) q = caller === null ? q.is('assigned_caller_id', null) : q.eq('assigned_caller_id', caller);
      if (from) q = q.gte('created_at', from);
      if (to) q = q.lt('created_at', to);
      return q.order('id').range(lo, hi);
    }, 50_000);
    contacts = new Map(rows.filter((r) => tagOk(r.id)).map((r) => [r.id, r]));
  }

  const base = [...contacts.values()].filter((c) => {
    // The lead's owner decides (a call request can lag behind a move).
    if (caller !== undefined && (c.assigned_caller_id ?? null) !== caller) return false;
    if (from && (!c.created_at || Date.parse(c.created_at) < Date.parse(from))) return false;
    return !(to && (!c.created_at || Date.parse(c.created_at) >= Date.parse(to)));
  });
  let found = base;
  if (search) {
    const q = search.toLowerCase();
    const digits = search.replace(/\D/g, '');
    found = base.filter((c) => (c.name ?? '').toLowerCase().includes(q) || (digits.length >= 4 && (c.phone ?? '').replace(/\D/g, '').includes(digits)));
    if (!found.length && digits.length < 4) {
      found = closeNames(search, base, 20);
      if (found.length) notes.push(`Nobody is called exactly "${search}"; these names are the closest`);
    }
  }
  const leadIds = found.map((c) => c.id);

  leadIds.sort((x, y) => {
    const ax = contacts.get(x)!.created_at ?? '';
    const ay = contacts.get(y)!.created_at ?? '';
    return newest ? ay.localeCompare(ax) : ax.localeCompare(ay);
  });
  const total = leadIds.length;
  const shown = leadIds.slice(0, limit);

  if (!byRequest && shown.length) {
    const rows = await fetchByIds<Req>(shown, (ids) =>
      ctx.db
        .from('callback_requests')
        .select('contact_id, status, priority, no_answer_count, requested_at')
        .eq('account_id', ctx.accountId)
        .neq('status', 'done')
        .in('contact_id', ids),
    );
    for (const r of rows) {
      const prev = req.get(r.contact_id);
      if (!prev || r.requested_at > prev.requested_at) req.set(r.contact_id, r);
    }
  }
  const tags = await tagsOf(ctx, shown);
  const title = [
    'Leads',
    ...allT.map((t) => t.name),
    ...(anyT.length ? [anyT.map((t) => t.name).join(' or ')] : []),
    ...noneT.map((t) => `without ${t.name}`),
    ...(status ? [STATUS_LABEL[status]] : []),
    ...(caller === undefined || ctx.callerId ? [] : [caller === null ? 'Unassigned' : (names.get(caller) ?? 'Caller')]),
  ].join(' · ');

  return {
    table: {
      title,
      total,
      columns: [
        { key: 'name', label: 'Name' },
        { key: 'phone', label: 'Phone' },
        { key: 'caller', label: 'Caller' },
        { key: 'status', label: 'Call status' },
        { key: 'priority', label: 'Priority' },
        { key: 'no_answer', label: "Didn't pick up" },
        { key: 'tags', label: 'Tags' },
        { key: 'came_in', label: 'Came in' },
      ],
      rows: shown.map((id) => {
        const c = contacts.get(id)!;
        const r = req.get(id);
        return {
          name: c.name,
          phone: c.phone,
          caller: c.assigned_caller_id ? (names.get(c.assigned_caller_id) ?? 'Caller') : 'Unassigned',
          status: r ? (STATUS_LABEL[r.status] ?? r.status) : null,
          priority: r?.priority === 'high' ? 'Yes' : null,
          no_answer: r?.no_answer_count ?? null,
          tags: (tags.get(id) ?? []).join(', ') || null,
          came_in: fmtDate(c.created_at, ctx.tzOffsetMin),
        };
      }),
    },
    ...(notes.length ? { note: notes.join('. ') } : {}),
  };
}

async function callers(ctx: Ctx, a: Record<string, unknown>): Promise<ToolResult> {
  const { from, to } = dayRange(a, ctx.tzOffsetMin);
  const [names, { data: cs }, owned, open, paid] = await Promise.all([
    memberNames(ctx),
    ctx.db.from('callers').select('user_id, status, lead_eligible, created_at').eq('account_id', ctx.accountId).order('created_at'),
    fetchAll<{ assigned_caller_id: string }>((lo, hi) =>
      ctx.db.from('contacts').select('assigned_caller_id').eq('account_id', ctx.accountId).not('assigned_caller_id', 'is', null).order('id').range(lo, hi),
    ),
    fetchAll<{ assigned_caller_id: string | null; status: string; priority: string | null }>((lo, hi) =>
      ctx.db.from('callback_requests').select('assigned_caller_id, status, priority').eq('account_id', ctx.accountId).neq('status', 'done').order('id').range(lo, hi),
    ),
    fetchAll<{ caller_id: string | null }>((lo, hi) => {
      let q = ctx.db.from('conversions').select('caller_id').eq('account_id', ctx.accountId);
      if (from) q = q.gte('converted_at', from);
      if (to) q = q.lt('converted_at', to);
      return q.order('id').range(lo, hi);
    }),
  ]);
  const count = <T,>(xs: T[], key: (x: T) => string | null) => {
    const m = new Map<string, number>();
    for (const x of xs) {
      const k = key(x);
      if (k) m.set(k, (m.get(k) ?? 0) + 1);
    }
    return m;
  };
  const leadsBy = count(owned, (x) => x.assigned_caller_id);
  const st = (s: string) => count(open.filter((x) => x.status === s), (x) => x.assigned_caller_id);
  const [newBy, calledBy, noAnsBy] = [st('new'), st('called'), st('no_answer')];
  const prioBy = count(open.filter((x) => x.priority === 'high'), (x) => x.assigned_caller_id);
  const paidBy = count(paid, (x) => x.caller_id);
  const rows = (cs ?? []).filter((c) => !ctx.callerId || c.user_id === ctx.callerId).map((c) => {
    const id = c.user_id as string;
    return {
      caller: names.get(id) ?? 'Caller',
      state: c.status === 'active' ? (c.lead_eligible ? 'Taking leads' : 'Not taking leads') : 'Paused',
      open_leads: leadsBy.get(id) ?? 0,
      not_called: newBy.get(id) ?? 0,
      spoke: calledBy.get(id) ?? 0,
      no_answer: noAnsBy.get(id) ?? 0,
      priority: prioBy.get(id) ?? 0,
      paid: paidBy.get(id) ?? 0,
    };
  });
  return {
    table: {
      title: from || to ? 'Callers (paid in the chosen dates)' : 'Callers',
      total: rows.length,
      columns: [
        { key: 'caller', label: 'Caller' },
        { key: 'state', label: 'State' },
        { key: 'open_leads', label: 'Open leads' },
        { key: 'not_called', label: 'Not called yet' },
        { key: 'spoke', label: 'Spoke to them' },
        { key: 'no_answer', label: "Didn't pick up" },
        { key: 'priority', label: 'Priority' },
        { key: 'paid', label: 'Paid' },
      ],
      rows,
    },
  };
}

const PAY_LABEL: Record<string, string> = { pending: 'Not paid yet', receipt: 'Receipt to verify', paid: 'Paid', part_paid: 'Part paid', closed: 'Not proceeding' };

/** Payment state per lead: the same rule as the Payments page (payments/status.ts). */
async function paymentRows(ctx: Ctx) {
  const { data: tr } = await ctx.db.from('payment_tracking').select('pending_tag, paid_tag, closed_tag').eq('account_id', ctx.accountId).maybeSingle();
  const tags = new Map((await accountTags(ctx)).map((t) => [t.name.trim().toLowerCase(), t.id]));
  const holders = async (name: unknown): Promise<Map<string, string>> => {
    const id = tags.get(String(name ?? '').toLowerCase());
    return id ? taggedWith(ctx, id) : new Map();
  };
  type Inst = { contact_id: string; amount: number | string; paid_on: string | null; created_at: string };
  const page = <T,>(table: string, cols: string, order: string) =>
    fetchAll<T>((lo, hi) => ctx.db.from(table).select(cols).eq('account_id', ctx.accountId).order(order).range(lo, hi) as never);
  const [link, paidTag, closed, receipt, records, inst, plans] = await Promise.all([
    holders(tr?.pending_tag ?? 'payment_link_sent'),
    holders(tr?.paid_tag ?? 'paid'),
    holders(tr?.closed_tag ?? 'manually_closed'),
    holders(PAYMENT_SCREENSHOT_TAG),
    page<{ contact_id: string; amount: number | string | null; paid_at: string }>('payment_records', 'contact_id, amount, paid_at', 'contact_id'),
    page<Inst>('payment_installments', 'contact_id, amount, paid_on, created_at', 'id'),
    page<{ contact_id: string; total_price: number | string; created_at: string }>('payment_plans', 'contact_id, total_price, created_at', 'contact_id'),
  ]);
  const got = new Map<string, number>();
  const last = new Map<string, string>();
  for (const x of inst) {
    got.set(x.contact_id, (got.get(x.contact_id) ?? 0) + (Number(x.amount) || 0));
    const at = x.paid_on ? `${x.paid_on}T06:30:00.000Z` : x.created_at;
    if (at > (last.get(x.contact_id) ?? '')) last.set(x.contact_id, at);
  }
  const record = new Map(records.map((r) => [r.contact_id, r]));
  const plan = new Map(plans.map((p) => [p.contact_id, p]));
  const out = new Map<string, { status: string; price: number | null; received: number | null; balance: number | null; at: string | null }>();
  for (const id of new Set([...link.keys(), ...paidTag.keys(), ...receipt.keys(), ...record.keys(), ...got.keys(), ...plan.keys()])) {
    const full = paidTag.has(id) || record.has(id);
    const money = got.get(id) ?? 0;
    const st = paymentStatus({ paid: full || money > 0, receiptAt: receipt.get(id) ?? null, closedAt: closed.get(id) ?? null });
    const p = plan.get(id);
    const price = p ? Number(p.total_price) : null;
    const received = money > 0 ? money : st === 'paid' ? (Number(record.get(id)?.amount) || null) : null;
    const balance = price === null ? null : Math.max(0, price - (received ?? 0));
    out.set(id, {
      status: st === 'paid' && !full && balance !== 0 ? 'part_paid' : st,
      price,
      received,
      balance,
      at: st === 'paid' ? (last.get(id) ?? record.get(id)?.paid_at ?? paidTag.get(id) ?? null) : st === 'receipt' ? (receipt.get(id) ?? null) : (link.get(id) ?? p?.created_at ?? null),
    });
  }
  return out;
}

const PAY_WORDS: [RegExp, string][] = [
  [/part|partial|advance|balance|owe|due|baki|baaki/i, 'part_paid'],
  [/receipt|screen ?-?shot|verify|proof/i, 'receipt'],
  [/not[ _-]?paid|un-?paid|pending|waiting|link/i, 'pending'],
  [/closed|not[ _-]?(proceeding|interested)|declined/i, 'closed'],
  [/^all$|everyone|everybody/i, 'all'],
  [/paid|full|received|done/i, 'paid'],
];

async function payments(ctx: Ctx, a: Record<string, unknown>): Promise<ToolResult> {
  const names = await memberNames(ctx);
  const callerName = str(a.caller);
  const caller = scopedCaller(ctx, callerName === undefined ? undefined : resolveCaller(callerName, names));
  const { from, to } = dayRange(a, ctx.tzOffsetMin);
  const asked = str(a.status) ?? 'paid';
  const want = PAY_WORDS.find(([re]) => re.test(asked))?.[1];
  if (!want) throw new ToolInputError(`Unknown payment status "${asked}". Use paid, part_paid, pending, receipt, closed or all`);
  const state = await paymentRows(ctx);
  const ids = [...state].filter(([, p]) => {
    // "paid" is everyone who paid something, part payers included.
    if (want !== 'all' && p.status !== want && !(want === 'paid' && p.status === 'part_paid')) return false;
    const at = p.at ? Date.parse(p.at) : null;
    if (from && (at === null || at < Date.parse(from))) return false;
    return !(to && (at === null || at >= Date.parse(to)));
  });
  const contacts = await contactsById(ctx, ids.map(([id]) => id));
  const rows = ids
    .filter(([id]) => contacts.has(id) && (caller === undefined || (contacts.get(id)!.assigned_caller_id ?? null) === caller))
    .sort((x, y) => (y[1].at ?? '').localeCompare(x[1].at ?? ''));
  const sum = (k: 'received' | 'balance') => rows.reduce((s, [, p]) => s + (p[k] ?? 0), 0);
  return {
    table: {
      title: `Payments · ${want === 'all' ? 'Everyone' : PAY_LABEL[want]} · ₹${sum('received').toLocaleString('en-IN')} received${sum('balance') ? ` · ₹${sum('balance').toLocaleString('en-IN')} due` : ''}`,
      total: rows.length,
      columns: [
        { key: 'name', label: 'Name' },
        { key: 'phone', label: 'Phone' },
        { key: 'status', label: 'Status' },
        { key: 'price', label: 'Full price' },
        { key: 'received', label: 'Received' },
        { key: 'balance', label: 'Balance' },
        { key: 'caller', label: 'Caller' },
        { key: 'date', label: want === 'paid' || want === 'part_paid' ? 'Last paid' : 'Date' },
      ],
      rows: rows.slice(0, rowLimit(a.limit)).map(([id, p]) => {
        const c = contacts.get(id)!;
        return {
          name: c.name,
          phone: c.phone,
          status: PAY_LABEL[p.status] ?? p.status,
          price: p.price,
          received: p.received,
          balance: p.balance,
          caller: c.assigned_caller_id ? (names.get(c.assigned_caller_id) ?? 'Caller') : 'Unassigned',
          date: fmtDate(p.at, ctx.tzOffsetMin),
        };
      }),
    },
  };
}

async function tagCounts(ctx: Ctx, a: Record<string, unknown>): Promise<ToolResult> {
  const names = await memberNames(ctx);
  const callerName = str(a.caller);
  const caller = scopedCaller(ctx, callerName === undefined ? undefined : resolveCaller(callerName, names));
  const tags = await accountTags(ctx);
  const owned =
    caller === undefined
      ? null
      : new Set(
          (
            await fetchAll<{ id: string }>((lo, hi) => {
              const q = ctx.db.from('contacts').select('id').eq('account_id', ctx.accountId);
              return (caller === null ? q.is('assigned_caller_id', null) : q.eq('assigned_caller_id', caller)).order('id').range(lo, hi);
            }, 50_000)
          ).map((r) => r.id),
        );
  const rows = await Promise.all(
    tags.slice(0, 60).map(async (t) => {
      if (owned) return { tag: t.name, leads: [...(await taggedWith(ctx, t.id)).keys()].filter((id) => owned.has(id)).length };
      const { count, error } = await ctx.db.from('contact_tags').select('contact_id', { count: 'exact', head: true }).eq('tag_id', t.id);
      if (error) throw new Error(error.message);
      return { tag: t.name, leads: count ?? 0 };
    }),
  );
  rows.sort((x, y) => y.leads - x.leads);
  return {
    table: {
      title: 'Leads per tag',
      total: rows.length,
      columns: [
        { key: 'tag', label: 'Tag' },
        { key: 'leads', label: 'Leads' },
      ],
      rows,
    },
  };
}

async function leadDetails(ctx: Ctx, a: Record<string, unknown>): Promise<ToolResult> {
  const search = str(a.search)?.replace(/[,()%*"\\]/g, ' ').trim();
  if (!search || search.length < 2) throw new ToolInputError('Give the lead\'s name or phone number');
  const digits = search.replace(/\D/g, '');
  const byPhone = digits.length >= 7;
  let q = ctx.db.from('contacts').select(CONTACT_COLS).eq('account_id', ctx.accountId);
  if (ctx.callerId) q = q.eq('assigned_caller_id', ctx.callerId);
  const { data, error } = await q
    .ilike(byPhone ? 'phone' : 'name', `%${byPhone ? digits.slice(-10) : search}%`)
    .order('created_at', { ascending: false })
    .limit(11);
  if (error) throw new Error(error.message);
  let people = (data ?? []) as ContactRow[];
  const exact = people.filter((p) => (p.name ?? '').trim().toLowerCase() === search.toLowerCase());
  if (exact.length === 1) people = exact;
  const guessed = !people.length;
  if (guessed) people = await similarLeads(ctx, search);
  if (!people.length) throw new ToolInputError(`No lead found for "${search}"${ctx.callerId ? ' in your leads' : ''}`);
  const names = await memberNames(ctx);
  const owner = (c: ContactRow) => (c.assigned_caller_id ? (names.get(c.assigned_caller_id) ?? 'Caller') : 'Unassigned');
  if (people.length > 1) {
    return {
      table: {
        title: `Leads like "${search}"`,
        total: people.length,
        columns: [
          { key: 'name', label: 'Name' },
          { key: 'phone', label: 'Phone' },
          { key: 'caller', label: 'Caller' },
          { key: 'came_in', label: 'Came in' },
        ],
        rows: people.slice(0, 10).map((c) => ({ name: c.name, phone: c.phone, caller: owner(c), came_in: fmtDate(c.created_at, ctx.tzOffsetMin) })),
      },
      note: 'More than one lead fits: ask which one, or give the phone number',
    };
  }

  const c = people[0];
  const [tags, calls, plan, inst, conv] = await Promise.all([
    tagsOf(ctx, [c.id]),
    ctx.db.from('callback_requests').select('status, priority, note, no_answer_count, requested_at').eq('account_id', ctx.accountId).eq('contact_id', c.id).order('requested_at', { ascending: false }).limit(3),
    ctx.db.from('payment_plans').select('total_price').eq('account_id', ctx.accountId).eq('contact_id', c.id).limit(1),
    ctx.db.from('payment_installments').select('amount, method, paid_on').eq('account_id', ctx.accountId).eq('contact_id', c.id).order('paid_on').limit(50),
    ctx.db.from('conversations').select('id').eq('account_id', ctx.accountId).eq('contact_id', c.id).limit(1),
  ]);
  const chat = conv.data?.[0]?.id as string | undefined;
  const { data: msgs } = chat
    ? await ctx.db.from('messages').select('sender_type, content_type, content_text, template_name, created_at').eq('conversation_id', chat).order('created_at', { ascending: false }).limit(8)
    : { data: [] };
  const received = (inst.data ?? []).reduce((s, p) => s + (Number(p.amount) || 0), 0);
  const price = plan.data?.[0] ? Number(plan.data[0].total_price) : null;
  const rows: Record<string, Cell>[] = [
    { what: 'Name', value: c.name },
    { what: 'Phone', value: c.phone },
    { what: 'Caller', value: owner(c) },
    { what: 'Came in', value: fmtDate(c.created_at, ctx.tzOffsetMin) },
    { what: 'Tags', value: (tags.get(c.id) ?? []).join(', ') || 'none' },
    ...(calls.data ?? []).map((r) => ({
      what: `Call request ${fmtDate(r.requested_at as string, ctx.tzOffsetMin) ?? ''}`,
      value: [STATUS_LABEL[r.status as string] ?? r.status, r.priority === 'high' ? 'priority' : null, r.no_answer_count ? `didn't pick up ${r.no_answer_count}x` : null, r.note ? `note: ${String(r.note).slice(0, 200)}` : null].filter(Boolean).join(' · '),
    })),
    { what: 'Payments', value: received ? (inst.data ?? []).map((p) => `₹${Number(p.amount).toLocaleString('en-IN')} on ${p.paid_on}`).join(', ') : 'none recorded' },
    ...(price === null ? [] : [{ what: 'Price / balance', value: `₹${price.toLocaleString('en-IN')} / ₹${Math.max(0, price - received).toLocaleString('en-IN')} due` }]),
    ...(msgs ?? []).map((m) => ({
      what: `${m.sender_type === 'customer' ? 'They wrote' : 'We wrote'} ${fmtDate(m.created_at as string, ctx.tzOffsetMin) ?? ''}`,
      value: String(m.content_text || (m.template_name ? `[template ${m.template_name}]` : `[${m.content_type}]`)).slice(0, 200),
    })),
  ];
  return {
    table: {
      title: c.name || c.phone || 'Lead',
      total: rows.length,
      columns: [
        { key: 'what', label: 'Detail' },
        { key: 'value', label: 'Value' },
      ],
      rows,
    },
    ...(guessed ? { note: `Nobody is called exactly "${search}"; this is the closest name` } : {}),
  };
}

async function broadcasts(ctx: Ctx, a: Record<string, unknown>): Promise<ToolResult> {
  if (ctx.callerId) throw new ToolInputError('Broadcast results are only for admins');
  const { from, to } = dayRange(a, ctx.tzOffsetMin);
  let q = ctx.db
    .from('broadcasts')
    .select('name, status, total_recipients, sent_count, delivered_count, read_count, replied_count, failed_count, created_at')
    .eq('account_id', ctx.accountId);
  if (from) q = q.gte('created_at', from);
  if (to) q = q.lt('created_at', to);
  const limit = rowLimit(a.limit);
  const { data, error } = await q.order('created_at', { ascending: false }).limit(Math.min(limit, 1000));
  if (error) throw new Error(error.message);
  const rows = (data ?? []).map((b) => ({
    name: b.name as string,
    status: b.status as string,
    recipients: (b.total_recipients as number) ?? 0,
    sent: (b.sent_count as number) ?? 0,
    delivered: (b.delivered_count as number) ?? 0,
    read: (b.read_count as number) ?? 0,
    replied: (b.replied_count as number) ?? 0,
    failed: (b.failed_count as number) ?? 0,
    created: fmtDate(b.created_at as string, ctx.tzOffsetMin),
  }));
  return {
    table: {
      title: 'Broadcasts',
      total: rows.length,
      columns: [
        { key: 'name', label: 'Name' },
        { key: 'status', label: 'Status' },
        { key: 'recipients', label: 'Recipients' },
        { key: 'sent', label: 'Sent' },
        { key: 'delivered', label: 'Delivered' },
        { key: 'read', label: 'Read' },
        { key: 'replied', label: 'Replied' },
        { key: 'failed', label: 'Failed' },
        { key: 'created', label: 'Created' },
      ],
      rows,
    },
  };
}

async function summary(ctx: Ctx, a: Record<string, unknown>): Promise<ToolResult> {
  // Default: this month in the admin's time zone.
  const local = new Date(Date.now() - ctx.tzOffsetMin * 60_000);
  const monthStart = `${local.toISOString().slice(0, 7)}-01`;
  const fromDay = str(a.from) ?? monthStart;
  const { from: start, to } = dayRange({ from: fromDay, to: a.to }, ctx.tzOffsetMin);
  const from = start!;
  const head = { count: 'exact' as const, head: true };
  const inRange = <Q extends { gte: (c: string, v: string) => Q; lt: (c: string, v: string) => Q }>(q: Q, col: string) => {
    let out = q.gte(col, from);
    if (to) out = out.lt(col, to);
    return out;
  };
  const me = ctx.callerId;
  const contacts = () => {
    const q = ctx.db.from('contacts').select('id', head).eq('account_id', ctx.accountId);
    return me ? q.eq('assigned_caller_id', me) : q;
  };
  const requests = ctx.db.from('callback_requests').select('id', head).eq('account_id', ctx.accountId).eq('status', 'new');
  const [all, fresh, notCalled, paid] = await Promise.all([
    contacts(),
    inRange(contacts(), 'created_at'),
    me ? requests.eq('assigned_caller_id', me) : requests,
    fetchAll<{ amount: number | string | null }>((lo, hi) => {
      const q = ctx.db.from('conversions').select('amount').eq('account_id', ctx.accountId);
      return inRange(me ? q.eq('caller_id', me) : q, 'converted_at').order('id').range(lo, hi);
    }),
  ]);
  const revenue = paid.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const range = `${fromDay} → ${str(a.to) ?? 'today'}`;
  return {
    stats: [
      { label: me ? 'My leads' : 'Total leads', value: (all.count ?? 0).toLocaleString('en-IN') },
      { label: 'New leads', value: (fresh.count ?? 0).toLocaleString('en-IN'), hint: range },
      { label: 'Paid', value: paid.length.toLocaleString('en-IN'), hint: range },
      { label: 'Revenue', value: `₹${revenue.toLocaleString('en-IN')}`, hint: range },
      { label: 'Not called yet', value: (notCalled.count ?? 0).toLocaleString('en-IN'), hint: 'right now' },
    ],
  };
}

const TOOLS: Record<string, (ctx: Ctx, a: Record<string, unknown>) => Promise<ToolResult>> = {
  leads,
  tags: tagCounts,
  lead_details: leadDetails,
  callers,
  payments,
  broadcasts,
  summary,
};

export function isTool(name: unknown): name is keyof typeof TOOLS {
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(TOOLS, name);
}

export async function runTool(ctx: Ctx, call: ToolCall): Promise<ToolResult> {
  if (!isTool(call.tool)) throw new ToolInputError(`Unknown tool "${call.tool}"`);
  const args = call.args && typeof call.args === 'object' && !Array.isArray(call.args) ? call.args : {};
  return TOOLS[call.tool](ctx, args);
}

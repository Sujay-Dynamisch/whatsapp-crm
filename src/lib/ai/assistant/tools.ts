// ============================================================
// AI Assistant (Agents → Playground → Assistant): read-only data tools.
//
// The model never writes SQL. It picks one of these fixed tools with a few
// simple arguments; each one reads only the caller's own account and
// returns a table (shown with CSV / PDF download) or a few numbers.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import { fetchAll } from '@/lib/supabase/fetch-all';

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
}
export interface ToolCall {
  tool: string;
  args?: Record<string, unknown>;
}

export class ToolInputError extends Error {}

export const MAX_ROWS = 5000;
const DEFAULT_ROWS = 500;

export const TOOL_DOCS = `
- "leads": list leads. args (all optional): caller (a caller's name, or "unassigned"), status ("new" = not called yet, "called" = spoke to them, "no_answer" = didn't pick up), priority (true), min_no_answer (number), tag (tag name, e.g. "paid"), from / to (YYYY-MM-DD, when the lead came in), search (name or phone), limit (default 500, max 5000), order ("newest" | "oldest").
- "callers": one row per caller: open leads, not called yet, spoke to them, didn't pick up, priority, paid. args: from / to (YYYY-MM-DD, for the paid count).
- "payments": paid leads (conversions). args: from / to (YYYY-MM-DD, paid date), caller (name), limit.
- "broadcasts": broadcast results (sent, delivered, read, replied, failed). args: from / to (YYYY-MM-DD, created), limit.
- "summary": headline numbers: total leads, new leads, paid, revenue, not called yet. args: from / to (YYYY-MM-DD; default this month).`.trim();

// ---------- helpers ----------

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** "YYYY-MM-DD" in the admin's time zone → ISO instant (start of that day, or of the next day). */
export function dayBound(d: unknown, tzOffsetMin: number, next = false): string | undefined {
  const s = str(d);
  if (!s) return undefined;
  if (!DATE_RE.test(s)) throw new ToolInputError(`"${s}" is not a date (use YYYY-MM-DD)`);
  const utcMidnight = Date.parse(`${s}T00:00:00Z`);
  if (Number.isNaN(utcMidnight)) throw new ToolInputError(`"${s}" is not a date`);
  // getTimezoneOffset(): minutes to ADD to local time to get UTC (IST = -330).
  return new Date(utcMidnight + tzOffsetMin * 60_000 + (next ? 86_400_000 : 0)).toISOString();
}

export function rowLimit(v: unknown): number {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_ROWS) : DEFAULT_ROWS;
}

const chunks = <T,>(xs: T[], n = 300): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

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
  if (name.toLowerCase() === 'unassigned') return null;
  const q = name.toLowerCase();
  const exact = [...names].find(([, n]) => n.toLowerCase() === q);
  const hits = exact ? [exact] : [...names].filter(([, n]) => n.toLowerCase().includes(q));
  if (hits.length === 0) throw new ToolInputError(`No caller named "${name}"`);
  if (hits.length > 1) throw new ToolInputError(`More than one caller matches "${name}": ${hits.map(([, n]) => n).join(', ')}`);
  return hits[0][0];
}

async function tagsOf(ctx: Ctx, contactIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!contactIds.length) return out;
  const { data: tags } = await ctx.db.from('tags').select('id, name').eq('account_id', ctx.accountId);
  const tagName = new Map((tags ?? []).map((t) => [t.id as string, t.name as string]));
  for (const part of chunks(contactIds)) {
    const { data } = await ctx.db.from('contact_tags').select('contact_id, tag_id').in('contact_id', part);
    for (const r of data ?? []) {
      const n = tagName.get(r.tag_id as string);
      if (!n) continue;
      const list = out.get(r.contact_id as string) ?? [];
      list.push(n);
      out.set(r.contact_id as string, list);
    }
  }
  return out;
}

async function contactsById(ctx: Ctx, ids: string[]) {
  const out = new Map<string, { name: string | null; phone: string | null; created_at: string | null; assigned_caller_id: string | null }>();
  for (const part of chunks(ids)) {
    const { data } = await ctx.db.from('contacts').select('id, name, phone, created_at, assigned_caller_id').eq('account_id', ctx.accountId).in('id', part);
    for (const c of data ?? []) {
      out.set(c.id as string, {
        name: (c.name as string | null) ?? null,
        phone: (c.phone as string | null) ?? null,
        created_at: (c.created_at as string | null) ?? null,
        assigned_caller_id: (c.assigned_caller_id as string | null) ?? null,
      });
    }
  }
  return out;
}

// ---------- tools ----------

async function leads(ctx: Ctx, a: Record<string, unknown>): Promise<ToolResult> {
  const names = await memberNames(ctx);
  const callerName = str(a.caller);
  const caller = scopedCaller(ctx, callerName === undefined ? undefined : resolveCaller(callerName, names));
  const status = str(a.status);
  if (status && !['new', 'called', 'no_answer'].includes(status)) throw new ToolInputError(`Unknown status "${status}"`);
  const priority = a.priority === true;
  const minNoAnswer = Math.max(0, Math.floor(Number(a.min_no_answer) || 0));
  const from = dayBound(a.from, ctx.tzOffsetMin);
  const to = dayBound(a.to, ctx.tzOffsetMin, true);
  const search = str(a.search)?.replace(/[,()%*]/g, ' ').trim();
  const limit = rowLimit(a.limit);
  const newest = a.order !== 'oldest';

  // Latest open call request per lead (status / priority / no-answer count).
  type Req = { contact_id: string; status: string; priority: string | null; no_answer_count: number | null; requested_at: string };
  let ids: string[];
  const req = new Map<string, Req>();
  const byRequest = Boolean(status || priority || minNoAnswer);

  if (byRequest) {
    const rows = await fetchAll<Req & { assigned_caller_id: string | null }>((lo, hi) => {
      let q = ctx.db
        .from('callback_requests')
        .select('contact_id, status, priority, no_answer_count, requested_at, assigned_caller_id')
        .eq('account_id', ctx.accountId)
        .neq('status', 'done');
      if (status) q = q.eq('status', status);
      if (priority) q = q.eq('priority', 'high');
      if (minNoAnswer) q = q.gte('no_answer_count', minNoAnswer);
      if (caller !== undefined) q = caller === null ? q.is('assigned_caller_id', null) : q.eq('assigned_caller_id', caller);
      return q.order('id').range(lo, hi);
    }, 50_000);
    for (const r of rows) {
      const prev = req.get(r.contact_id);
      if (!prev || r.requested_at > prev.requested_at) req.set(r.contact_id, r);
    }
    ids = [...req.keys()];
  } else {
    const rows = await fetchAll<{ id: string }>((lo, hi) => {
      let q = ctx.db.from('contacts').select('id').eq('account_id', ctx.accountId);
      if (caller !== undefined) q = caller === null ? q.is('assigned_caller_id', null) : q.eq('assigned_caller_id', caller);
      if (from) q = q.gte('created_at', from);
      if (to) q = q.lt('created_at', to);
      if (search) q = q.or(`name.ilike.%${search}%,phone.ilike.%${search}%`);
      return q.order('id').range(lo, hi);
    }, 50_000);
    ids = rows.map((r) => r.id);
  }

  const contacts = await contactsById(ctx, ids);
  let list = ids.filter((id) => contacts.has(id));
  if (byRequest) {
    list = list.filter((id) => {
      const c = contacts.get(id)!;
      if (caller !== undefined && c.assigned_caller_id !== caller) return false; // request lagging a move
      if (from && (!c.created_at || c.created_at < from)) return false;
      if (to && (!c.created_at || c.created_at >= to)) return false;
      if (search && !`${c.name ?? ''} ${c.phone ?? ''}`.toLowerCase().includes(search.toLowerCase())) return false;
      return true;
    });
  }

  const tagFilter = str(a.tag)?.toLowerCase();
  let tags = new Map<string, string[]>();
  if (tagFilter) {
    tags = await tagsOf(ctx, list);
    list = list.filter((id) => (tags.get(id) ?? []).some((t) => t.toLowerCase() === tagFilter));
  }

  list.sort((x, y) => {
    const ax = contacts.get(x)!.created_at ?? '';
    const ay = contacts.get(y)!.created_at ?? '';
    return newest ? ay.localeCompare(ax) : ax.localeCompare(ay);
  });
  const total = list.length;
  const shown = list.slice(0, limit);

  if (!byRequest && shown.length) {
    for (const part of chunks(shown)) {
      const { data } = await ctx.db
        .from('callback_requests')
        .select('contact_id, status, priority, no_answer_count, requested_at')
        .eq('account_id', ctx.accountId)
        .neq('status', 'done')
        .in('contact_id', part);
      for (const r of (data ?? []) as Req[]) {
        const prev = req.get(r.contact_id);
        if (!prev || r.requested_at > prev.requested_at) req.set(r.contact_id, r);
      }
    }
  }
  if (!tagFilter) tags = await tagsOf(ctx, shown);

  return {
    table: {
      title: 'Leads',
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
  };
}

async function callers(ctx: Ctx, a: Record<string, unknown>): Promise<ToolResult> {
  const from = dayBound(a.from, ctx.tzOffsetMin);
  const to = dayBound(a.to, ctx.tzOffsetMin, true);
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

async function payments(ctx: Ctx, a: Record<string, unknown>): Promise<ToolResult> {
  const names = await memberNames(ctx);
  const callerName = str(a.caller);
  const caller = scopedCaller(ctx, callerName === undefined ? undefined : resolveCaller(callerName, names));
  const from = dayBound(a.from, ctx.tzOffsetMin);
  const to = dayBound(a.to, ctx.tzOffsetMin, true);
  const rows = await fetchAll<{ contact_id: string; caller_id: string | null; amount: number | string | null; source: string; converted_at: string }>((lo, hi) => {
    let q = ctx.db.from('conversions').select('contact_id, caller_id, amount, source, converted_at').eq('account_id', ctx.accountId);
    if (from) q = q.gte('converted_at', from);
    if (to) q = q.lt('converted_at', to);
    if (caller !== undefined) q = caller === null ? q.is('caller_id', null) : q.eq('caller_id', caller);
    return q.order('id').range(lo, hi);
  });
  rows.sort((x, y) => y.converted_at.localeCompare(x.converted_at));
  const shown = rows.slice(0, rowLimit(a.limit));
  const contacts = await contactsById(ctx, shown.map((r) => r.contact_id));
  const revenue = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  return {
    table: {
      title: `Paid leads · ₹${revenue.toLocaleString('en-IN')}`,
      total: rows.length,
      columns: [
        { key: 'name', label: 'Name' },
        { key: 'phone', label: 'Phone' },
        { key: 'amount', label: 'Amount' },
        { key: 'caller', label: 'Caller' },
        { key: 'source', label: 'How' },
        { key: 'paid_on', label: 'Paid on' },
      ],
      rows: shown.map((r) => ({
        name: contacts.get(r.contact_id)?.name ?? null,
        phone: contacts.get(r.contact_id)?.phone ?? null,
        amount: r.amount === null ? null : Number(r.amount),
        caller: r.caller_id ? (names.get(r.caller_id) ?? 'Caller') : null,
        source: r.source.replace(/_/g, ' '),
        paid_on: fmtDate(r.converted_at, ctx.tzOffsetMin),
      })),
    },
  };
}

async function broadcasts(ctx: Ctx, a: Record<string, unknown>): Promise<ToolResult> {
  if (ctx.callerId) throw new ToolInputError('Broadcast results are only for admins');
  const from = dayBound(a.from, ctx.tzOffsetMin);
  const to = dayBound(a.to, ctx.tzOffsetMin, true);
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
  const from = dayBound(fromDay, ctx.tzOffsetMin)!;
  const to = dayBound(a.to, ctx.tzOffsetMin, true);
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

const TOOLS: Record<string, (ctx: Ctx, a: Record<string, unknown>) => Promise<ToolResult>> = { leads, callers, payments, broadcasts, summary };

export function isTool(name: unknown): name is keyof typeof TOOLS {
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(TOOLS, name);
}

export async function runTool(ctx: Ctx, call: ToolCall): Promise<ToolResult> {
  if (!isTool(call.tool)) throw new ToolInputError(`Unknown tool "${call.tool}"`);
  const args = call.args && typeof call.args === 'object' && !Array.isArray(call.args) ? call.args : {};
  return TOOLS[call.tool](ctx, args);
}

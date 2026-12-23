// ============================================================
// Bulk move of leads between callers, with filters (Callers → Move leads).
//
//   from      one or more callers and/or Admin Unassigned
//   filters   call status (Not called yet / Spoke to them / Didn't pick up),
//             priority, a date range (lead came in, or last call outcome),
//             "didn't pick up N+ times", skip paid / closed / unsubscribed,
//             a limit (oldest or newest first)
//   to        one caller, shared evenly across active callers, shared among
//             chosen callers, or Admin Unassigned
//   options   mark as Priority, show as "Not called yet" for the new
//             caller, notify the new owners
//
// No status / priority / date / count filter = every open lead of the
// source (the original "caller resigned" bulk move). Each lead moves with
// reassignContact (owner + open engagement + open callbacks + audit), so
// it is exactly a manual reassignment.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import { UUID_RE } from '@/lib/journeys/api';
import { fetchAll } from '@/lib/supabase/fetch-all';

import { reassignContact, releasedContacts } from './server';

export const MOVE_MAX = 2000;
export const MOVE_STATUSES = ['new', 'called', 'no_answer'] as const;
export type MoveStatus = (typeof MOVE_STATUSES)[number];
/** Leads with these tags are skipped when "Skip paid / closed" is on. */
export const CLOSED_TAGS = ['paid', 'customer', 'unsubscribe', 'closed_lost', 'manually_closed'];

export interface MoveRequest {
  from: (string | null)[]; // null = Admin Unassigned
  statuses: MoveStatus[]; // empty = any
  priority: 'any' | 'high' | 'normal';
  dateField: 'requested' | 'handled';
  dateFrom: string | null; // ISO, inclusive
  dateTo: string | null; // ISO, exclusive
  minNoAnswer: number;
  excludeClosed: boolean;
  limit: number;
  order: 'oldest' | 'newest';
  to: { kind: 'caller'; id: string } | { kind: 'round_robin' } | { kind: 'chosen'; ids: string[] } | { kind: 'unassigned' };
  markPriority: boolean;
  resetToNew: boolean;
  notify: boolean;
}

export class MoveInputError extends Error {}

const iso = (v: unknown): string | null => {
  if (typeof v !== 'string' || !v) return null;
  const t = Date.parse(v);
  if (Number.isNaN(t)) throw new MoveInputError('Pick valid dates');
  return new Date(t).toISOString();
};

/** Validate the JSON body. Accepts the original `{ from, to }` shape too. */
export function parseMoveRequest(body: Record<string, unknown>): MoveRequest {
  const rawFrom = Array.isArray(body.from) ? body.from : [body.from];
  const from = rawFrom.map((f) => (f === 'unassigned' ? null : f));
  if (!from.length || from.some((f) => f !== null && !(typeof f === 'string' && UUID_RE.test(f)))) {
    throw new MoveInputError('Choose whose leads to move');
  }

  const statuses = (Array.isArray(body.statuses) ? body.statuses : []).filter((s): s is MoveStatus =>
    (MOVE_STATUSES as readonly string[]).includes(s as string),
  );
  const priority = body.priority === 'high' || body.priority === 'normal' ? body.priority : 'any';
  const dateField = body.dateField === 'handled' ? 'handled' : 'requested';
  const dateFrom = iso(body.dateFrom);
  const dateTo = iso(body.dateTo);
  if (dateFrom && dateTo && dateFrom >= dateTo) throw new MoveInputError('The start date must be before the end date');
  const minNoAnswer = Math.max(0, Math.min(50, Math.floor(Number(body.minNoAnswer) || 0)));
  const limit = Math.max(0, Math.min(MOVE_MAX, Math.floor(Number(body.limit) || 0)));

  const t = body.to;
  let to: MoveRequest['to'];
  if (t === 'round_robin') to = { kind: 'round_robin' };
  else if (t === 'unassigned') to = { kind: 'unassigned' };
  else if (Array.isArray(t)) {
    const ids = [...new Set(t.filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)))];
    if (!ids.length) throw new MoveInputError('Choose at least one caller to share the leads with');
    to = { kind: 'chosen', ids };
  } else if (typeof t === 'string' && UUID_RE.test(t)) to = { kind: 'caller', id: t };
  else throw new MoveInputError('Choose where to move them');

  return {
    from,
    statuses,
    priority,
    dateField,
    dateFrom,
    dateTo,
    minNoAnswer,
    excludeClosed: body.excludeClosed !== false,
    limit,
    order: body.order === 'newest' ? 'newest' : 'oldest',
    to,
    markPriority: body.markPriority === true,
    resetToNew: body.resetToNew === true,
    notify: body.notify !== false,
  };
}

/** Any filter beyond "whose leads" → pick leads by their open callback requests. */
export function isFiltered(r: Pick<MoveRequest, 'statuses' | 'priority' | 'dateFrom' | 'dateTo' | 'minNoAnswer'>): boolean {
  return r.statuses.length > 0 || r.priority !== 'any' || !!r.dateFrom || !!r.dateTo || r.minNoAnswer > 0;
}

/** Share leads in turn across the targets: lead i → targets[i % n]. */
export function planTargets<T>(contactIds: string[], targets: T[]): Map<string, T> {
  const plan = new Map<string, T>();
  contactIds.forEach((id, i) => plan.set(id, targets[i % targets.length]));
  return plan;
}

interface Candidate {
  contactId: string;
  owner: string | null;
  status: string | null;
  priority: string | null;
  at: string;
}

const chunks = <T,>(xs: T[], n = 300): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/** The leads that match, in the chosen order (not yet limited). */
export async function findLeads(db: SupabaseClient, accountId: string, r: MoveRequest): Promise<Candidate[]> {
  const callerSources = r.from.filter((f): f is string => f !== null);
  const fromUnassigned = r.from.includes(null);
  const byContact = new Map<string, Candidate>();
  const keep = (c: Candidate) => {
    const prev = byContact.get(c.contactId);
    // One row per lead: its most recent open request.
    if (!prev || c.at > prev.at) byContact.set(c.contactId, c);
  };

  if (isFiltered(r)) {
    type Row = { contact_id: string; assigned_caller_id: string | null; status: string; priority: string | null; requested_at: string; handled_at: string | null; no_answer_count: number | null };
    const run = (owner: 'callers' | 'unassigned') =>
      fetchAll<Row>((lo, hi) => {
        let q = db
          .from('callback_requests')
          .select('contact_id, assigned_caller_id, status, priority, requested_at, handled_at, no_answer_count')
          .eq('account_id', accountId)
          .neq('status', 'done');
        q = owner === 'callers' ? q.in('assigned_caller_id', callerSources) : q.is('assigned_caller_id', null);
        if (r.statuses.length) q = q.in('status', r.statuses);
        if (r.priority !== 'any') q = q.eq('priority', r.priority);
        const col = r.dateField === 'handled' ? 'handled_at' : 'requested_at';
        if (r.dateFrom) q = q.gte(col, r.dateFrom);
        if (r.dateTo) q = q.lt(col, r.dateTo);
        if (r.minNoAnswer > 0) q = q.gte('no_answer_count', r.minNoAnswer);
        return q.order('id').range(lo, hi);
      });
    const rows = [...(callerSources.length ? await run('callers') : []), ...(fromUnassigned ? await run('unassigned') : [])];
    for (const x of rows) {
      keep({
        contactId: x.contact_id,
        owner: x.assigned_caller_id,
        status: x.status,
        priority: x.priority,
        at: (r.dateField === 'handled' ? x.handled_at : null) ?? x.requested_at,
      });
    }
  } else {
    // Every open lead of the source (the original bulk move).
    if (callerSources.length) {
      const rows = await fetchAll<{ id: string; assigned_caller_id: string; created_at: string }>((lo, hi) =>
        db.from('contacts').select('id, assigned_caller_id, created_at').eq('account_id', accountId).in('assigned_caller_id', callerSources).order('id').range(lo, hi),
      );
      for (const x of rows) keep({ contactId: x.id, owner: x.assigned_caller_id, status: null, priority: null, at: x.created_at });
    }
    if (fromUnassigned) {
      const [eng, cbs] = await Promise.all([
        fetchAll<{ contact_id: string }>((lo, hi) =>
          db.from('engagements').select('contact_id').eq('account_id', accountId).eq('status', 'open').is('assigned_caller_id', null).order('id').range(lo, hi),
        ),
        fetchAll<{ contact_id: string }>((lo, hi) =>
          db.from('callback_requests').select('contact_id').eq('account_id', accountId).neq('status', 'done').is('assigned_caller_id', null).order('id').range(lo, hi),
        ),
      ]);
      const released = [...(await releasedContacts(db, accountId)).keys()];
      for (const id of new Set([...eng, ...cbs].map((x) => x.contact_id).concat(released))) {
        keep({ contactId: id, owner: null, status: null, priority: null, at: '' });
      }
    }
  }

  let list = [...byContact.values()];

  // The lead itself must still belong to the source (a request can lag a move).
  if (list.length) {
    const owners = new Map<string, string | null>();
    for (const part of chunks(list.map((c) => c.contactId))) {
      const { data } = await db.from('contacts').select('id, assigned_caller_id').eq('account_id', accountId).in('id', part);
      for (const c of data ?? []) owners.set(c.id as string, (c.assigned_caller_id as string | null) ?? null);
    }
    list = list.filter((c) => owners.has(c.contactId) && r.from.includes(owners.get(c.contactId) ?? null)).map((c) => ({ ...c, owner: owners.get(c.contactId) ?? null }));
  }

  if (r.excludeClosed && list.length) {
    const { data: tags } = await db.from('tags').select('id').eq('account_id', accountId).in('name', CLOSED_TAGS);
    const tagIds = (tags ?? []).map((t) => t.id as string);
    if (tagIds.length) {
      const closed = new Set<string>();
      for (const part of chunks(list.map((c) => c.contactId))) {
        const { data } = await db.from('contact_tags').select('contact_id').in('contact_id', part).in('tag_id', tagIds);
        for (const x of data ?? []) closed.add(x.contact_id as string);
      }
      list = list.filter((c) => !closed.has(c.contactId));
    }
  }

  list.sort((a, b) => (r.order === 'newest' ? b.at.localeCompare(a.at) : a.at.localeCompare(b.at)));
  return list;
}

/** Resolve the receiving callers (active ones only). */
export async function resolveTargets(db: SupabaseClient, accountId: string, r: MoveRequest): Promise<(string | null)[]> {
  if (r.to.kind === 'unassigned') return [null];
  const { data } = await db
    .from('callers')
    .select('user_id, lead_eligible, created_at')
    .eq('account_id', accountId)
    .eq('status', 'active')
    .order('created_at', { ascending: true });
  const active = (data ?? []) as { user_id: string; lead_eligible: boolean }[];
  const isActive = (id: string) => active.some((c) => c.user_id === id);
  if (r.to.kind === 'round_robin') {
    const ids = active.filter((c) => c.lead_eligible && !r.from.includes(c.user_id)).map((c) => c.user_id);
    if (!ids.length) throw new MoveInputError('No other active caller is taking leads');
    return ids;
  }
  const ids = r.to.kind === 'caller' ? [r.to.id] : r.to.ids;
  if (ids.some((id) => !isActive(id))) throw new MoveInputError('Pick active callers only');
  if (r.to.kind === 'caller' && r.from.length === 1 && r.from[0] === r.to.id) throw new MoveInputError('Pick a different caller');
  return ids;
}

export interface MovePreview {
  count: number;
  total: number; // matches before the limit
  byStatus: Record<string, number>;
  priority: number;
  perTarget: Record<string, number>; // 'unassigned' for Admin Unassigned
  /** The first PREVIEW_LIST leads, in move order, for the admin to check. */
  leads: { id: string; name: string | null; phone: string | null; status: string | null; priority: string | null; from: string; to: string }[];
}

export const PREVIEW_LIST = 200;

const targetKey = (t: string | null) => t ?? 'unassigned';

export async function previewMove(db: SupabaseClient, accountId: string, r: MoveRequest): Promise<MovePreview> {
  const all = await findLeads(db, accountId, r);
  const leads = r.limit ? all.slice(0, r.limit) : all.slice(0, MOVE_MAX);
  const targets = await resolveTargets(db, accountId, r);
  const plan = planTargets(
    leads.map((l) => l.contactId),
    targets,
  );
  const byStatus: Record<string, number> = {};
  for (const l of leads) if (l.status) byStatus[l.status] = (byStatus[l.status] ?? 0) + 1;
  const perTarget: Record<string, number> = {};
  for (const t of plan.values()) perTarget[targetKey(t)] = (perTarget[targetKey(t)] ?? 0) + 1;
  const shown = leads.slice(0, PREVIEW_LIST);
  const info = new Map<string, { name: string | null; phone: string | null }>();
  if (shown.length) {
    const { data } = await db.from('contacts').select('id, name, phone').eq('account_id', accountId).in('id', shown.map((l) => l.contactId));
    for (const c of data ?? []) info.set(c.id as string, { name: (c.name as string | null) ?? null, phone: (c.phone as string | null) ?? null });
  }
  return {
    count: leads.length,
    total: all.length,
    byStatus,
    priority: leads.filter((l) => l.priority === 'high').length,
    perTarget,
    leads: shown.map((l) => ({
      id: l.contactId,
      name: info.get(l.contactId)?.name ?? null,
      phone: info.get(l.contactId)?.phone ?? null,
      status: l.status,
      priority: l.priority,
      from: targetKey(l.owner),
      to: targetKey(plan.get(l.contactId) ?? null),
    })),
  };
}

export async function runMove(
  db: SupabaseClient,
  accountId: string,
  actorId: string,
  r: MoveRequest,
): Promise<{ moved: number; skipped: number; perCaller: Record<string, number> }> {
  const all = await findLeads(db, accountId, r);
  const leads = r.limit ? all.slice(0, r.limit) : all.slice(0, MOVE_MAX);
  const targets = await resolveTargets(db, accountId, r);
  // A lead never "moves" to the caller who already owns it.
  const plan = planTargets(
    leads.map((l) => l.contactId),
    targets,
  );
  const reason = r.to.kind === 'round_robin' || r.to.kind === 'chosen' ? 'BULK_REASSIGNMENT_ROUND_ROBIN' : 'BULK_REASSIGNMENT';

  const perCaller: Record<string, number> = {};
  const moved: string[] = [];
  let skipped = 0;
  for (const lead of leads) {
    const to = plan.get(lead.contactId) ?? null;
    if (to === lead.owner) {
      skipped++;
      continue;
    }
    // expectFrom: leave it alone if someone moved it since we looked.
    await reassignContact(db, { accountId, contactId: lead.contactId, toCallerId: to, actorId, reason, notify: false, expectFrom: lead.owner });
    moved.push(lead.contactId);
    if (to) perCaller[to] = (perCaller[to] ?? 0) + 1;
  }

  // Options on the moved leads' open requests.
  if (moved.length && (r.markPriority || r.resetToNew)) {
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (r.markPriority) patch.priority = 'high';
    if (r.resetToNew) patch.status = 'new';
    for (const part of chunks(moved)) {
      await db.from('callback_requests').update(patch).eq('account_id', accountId).in('contact_id', part).neq('status', 'done');
    }
  }

  if (r.notify) {
    const rows = Object.entries(perCaller).map(([callerId, n]) => ({
      account_id: accountId,
      user_id: callerId,
      type: 'callback_assigned',
      title: `${n} lead${n === 1 ? '' : 's'} assigned to you`,
      body: 'Open Callbacks to see your new leads.',
    }));
    if (rows.length) await db.from('notifications').insert(rows);
  }

  return { moved: moved.length, skipped, perCaller };
}

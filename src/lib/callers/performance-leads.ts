// Leads behind one Caller report number (CSV downloads). See
// /api/callers/performance/leads. Column rules: EVENT_METRICS / OPEN_METRICS.

import type { SupabaseClient } from '@supabase/supabase-js';

import { EVENT_METRICS, OPEN_METRICS, type EventMetric, type OpenMetric, type PerfRequest } from './performance';
import { fetchAll } from '@/lib/supabase/fetch-all';

const CHUNK = 300;

type Contact = { name?: string | null; phone?: string | null } | null;
type Req = PerfRequest & { contact_id: string; contacts?: Contact | Contact[] };
export interface LeadRow {
  callerId: string;
  name: string | null;
  phone: string | null;
  /** Times in the dates (activity columns); 1 otherwise. */
  times: number;
  /** When it happened (last time, for activity) / when they paid / requested. */
  at: string | null;
  status: string | null;
  priority: string | null;
  requestedAt: string | null;
  scheduledFor: string | null;
  /** Note text / payment link / amount paid. */
  detail: string | null;
}

const REQ_COLS = 'id, contact_id, assigned_caller_id, status, priority, requested_at, scheduled_for, contacts(name, phone)';
const one = (c: Req['contacts']): Contact => (Array.isArray(c) ? c[0] : c) ?? null;
const reqRow = (q: Req, callerId: string, at: string | null): LeadRow => ({
  callerId,
  name: one(q.contacts)?.name ?? null,
  phone: one(q.contacts)?.phone ?? null,
  times: 1,
  at,
  status: q.status,
  priority: q.priority,
  requestedAt: q.requested_at,
  scheduledFor: q.scheduled_for,
  detail: null,
});

export async function loadMetricLeads(
  admin: SupabaseClient,
  accountId: string,
  { metric, caller, from: F, to: T }: { metric: string; caller: string | null; from: string; to: string }
): Promise<LeadRow[]> {
  const isEvent = Object.hasOwn(EVENT_METRICS, metric);
  let rows: LeadRow[] = [];

  if (isEvent) {
    const test = EVENT_METRICS[metric as EventMetric];
    const kind = metric === 'notes' ? 'note' : metric === 'links' ? 'payment_link' : 'status';
    const events = (
      await fetchAll<{ callback_id: string; kind: string; value: string | null; detail: string | null; actor_id: string | null; created_at: string }>((lo, hi) => {
        let q = admin
          .from('callback_events')
          .select('callback_id, kind, value, detail, actor_id, created_at')
          .eq('account_id', accountId)
          .eq('kind', kind)
          .gte('created_at', F)
          .lt('created_at', T);
        if (caller) q = q.eq('actor_id', caller);
        return q.order('id').range(lo, hi);
      })
    ).filter((e) => e.actor_id && test(e));

    const ids = [...new Set(events.map((e) => e.callback_id))];
    const reqs = new Map<string, Req>();
    for (let i = 0; i < ids.length; i += CHUNK) {
      const { data, error } = await admin.from('callback_requests').select(REQ_COLS).eq('account_id', accountId).in('id', ids.slice(i, i + CHUNK));
      if (error) throw error;
      for (const q of (data ?? []) as unknown as Req[]) reqs.set(q.id, q);
    }
    const byKey = new Map<string, LeadRow & { _details: string[] }>();
    for (const e of events) {
      const key = `${e.actor_id}|${e.callback_id}`;
      let r = byKey.get(key);
      if (!r) {
        const q = reqs.get(e.callback_id);
        r = { ...(q ? reqRow(q, e.actor_id!, e.created_at) : { ...reqRow({} as Req, e.actor_id!, e.created_at), status: null }), times: 0, _details: [] };
        byKey.set(key, r);
      }
      r.times++;
      if (!r.at || e.created_at > r.at) r.at = e.created_at;
      const d = (e.detail ?? (kind === 'payment_link' ? '' : e.value) ?? '').trim();
      if (kind !== 'status' && d) r._details.push(d);
    }
    rows = [...byKey.values()].map(({ _details, ...r }) => ({ ...r, detail: _details.length ? _details.join(' | ') : null }));
  } else if (metric === 'paid') {
    const conv = await fetchAll<{ caller_id: string | null; converted_at: string; amount: number | null; contact_id: string; contacts?: Contact | Contact[] }>((lo, hi) => {
      let q = admin
        .from('conversions')
        .select('caller_id, converted_at, amount, contact_id, contacts(name, phone)')
        .eq('account_id', accountId)
        .gte('converted_at', F)
        .lt('converted_at', T);
      q = caller ? q.eq('caller_id', caller) : q.not('caller_id', 'is', null);
      return q.order('id').range(lo, hi);
    });
    rows = conv.map((c) => ({
      callerId: c.caller_id!,
      name: one(c.contacts)?.name ?? null,
      phone: one(c.contacts)?.phone ?? null,
      times: 1,
      at: c.converted_at,
      status: 'paid',
      priority: null,
      requestedAt: null,
      scheduledFor: null,
      detail: c.amount != null ? String(c.amount) : null,
    }));
  } else {
    // received (in range) or a right-now column (open requests).
    const now = Date.now();
    const reqs = await fetchAll<Req>((lo, hi) => {
      let q = admin.from('callback_requests').select(REQ_COLS).eq('account_id', accountId);
      q = metric === 'received' ? q.gte('requested_at', F).lt('requested_at', T) : q.neq('status', 'done');
      q = caller ? q.eq('assigned_caller_id', caller) : q.not('assigned_caller_id', 'is', null);
      return q.order('id').range(lo, hi);
    });
    rows = reqs
      .filter((q) => metric === 'received' || OPEN_METRICS[metric as OpenMetric](q, now))
      .map((q) => reqRow(q, q.assigned_caller_id!, q.requested_at));
  }

  rows.sort((a, b) => a.callerId.localeCompare(b.callerId) || (b.at ?? '').localeCompare(a.at ?? ''));
  return rows;
}

// ============================================================
// GET /api/callers/performance?from=<ISO>&to=<ISO>&tz=<offset>
//     [&caller=<user id>]  — also that caller's open requests (pending list)
// Caller report: each caller's calls made / reached / no answer /
// completed / notes / payment links / paid in [from, to), per day, plus
// what is open right now. Same access as the Callers page.
// ============================================================

import { NextResponse } from 'next/server';

import { toErrorResponse } from '@/lib/auth/account';
import { computePerformance, type PerfEvent, type PerfRequest } from '@/lib/callers/performance';
import { requireCallersAccess } from '@/lib/callers/server';
import { fetchAll } from '@/lib/supabase/fetch-all';

const DAY_MS = 864e5;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PENDING_LIMIT = 300;

export async function GET(request: Request) {
  try {
    const { admin, accountId } = await requireCallersAccess('view');
    const p = new URL(request.url).searchParams;
    const from = new Date(p.get('from') ?? '');
    const to = new Date(p.get('to') ?? '');
    const tz = Math.max(-840, Math.min(840, Number(p.get('tz')) || 0));
    const caller = p.get('caller');
    if (isNaN(from.getTime()) || isNaN(to.getTime()) || from >= to || to.getTime() - from.getTime() > 400 * DAY_MS) {
      return NextResponse.json({ error: 'Pick a valid date range (up to 1 year)' }, { status: 400 });
    }
    if (caller && !UUID_RE.test(caller)) return NextResponse.json({ error: 'Invalid caller' }, { status: 400 });
    const F = from.toISOString();
    const T = to.toISOString();

    const [profiles, callers, presence, events, received, open, conversions] = await Promise.all([
      admin.from('profiles').select('user_id, full_name, email').eq('account_id', accountId),
      admin.from('callers').select('user_id, status, lead_eligible').eq('account_id', accountId),
      admin.from('member_presence').select('user_id, status, last_seen_at').eq('account_id', accountId),
      fetchAll<PerfEvent>((lo, hi) =>
        admin
          .from('callback_events')
          .select('callback_id, kind, value, actor_id, created_at')
          .eq('account_id', accountId)
          .gte('created_at', F)
          .lt('created_at', T)
          .order('id')
          .range(lo, hi)
      ),
      fetchAll<PerfRequest>((lo, hi) =>
        admin
          .from('callback_requests')
          .select('id, assigned_caller_id, status, priority, requested_at, scheduled_for')
          .eq('account_id', accountId)
          .gte('requested_at', F)
          .lt('requested_at', T)
          .order('id')
          .range(lo, hi)
      ),
      fetchAll<PerfRequest>((lo, hi) =>
        admin
          .from('callback_requests')
          .select('id, assigned_caller_id, status, priority, requested_at, scheduled_for')
          .eq('account_id', accountId)
          .neq('status', 'done')
          .order('id')
          .range(lo, hi)
      ),
      fetchAll<{ caller_id: string | null; converted_at: string }>((lo, hi) =>
        admin.from('conversions').select('caller_id, converted_at').eq('account_id', accountId).gte('converted_at', F).lt('converted_at', T).order('id').range(lo, hi)
      ),
    ]);
    for (const res of [profiles, callers, presence]) if (res.error) throw res.error;

    // First call (Called / No answer, any time) for the requests received in the range.
    const firstCallAt = new Map<string, string>();
    const ids = received.map((r) => r.id);
    for (let i = 0; i < ids.length; i += 300) {
      const { data, error } = await admin
        .from('callback_events')
        .select('callback_id, created_at')
        .eq('kind', 'status')
        .in('value', ['called', 'no_answer'])
        .in('callback_id', ids.slice(i, i + 300))
        .order('created_at');
      if (error) throw error;
      for (const e of data ?? []) if (!firstCallAt.has(e.callback_id as string)) firstCallAt.set(e.callback_id as string, e.created_at as string);
    }

    const result = computePerformance({
      callerIds: (callers.data ?? []).map((c) => c.user_id as string),
      events,
      received,
      firstCallAt,
      open,
      conversions,
      tz,
      now: Date.now(),
    });

    const names = new Map((profiles.data ?? []).map((p) => [p.user_id as string, ((p.full_name as string) || (p.email as string) || 'Unknown').trim()]));
    const callerInfo = new Map((callers.data ?? []).map((c) => [c.user_id as string, c]));
    const seen = new Map((presence.data ?? []).map((p) => [p.user_id as string, p]));
    const now = Date.now();
    const rows = result.callers
      // Members no longer in the account and with nothing in the range are dropped.
      .filter((r) => names.has(r.callerId) || r.totals.calls > 0)
      .map((r) => {
        const c = callerInfo.get(r.callerId);
        const pr = seen.get(r.callerId);
        const lastSeen = (pr?.last_seen_at as string | undefined) ?? null;
        return {
          ...r,
          name: names.get(r.callerId) ?? 'Former member',
          isCaller: !!c,
          active: c ? c.status === 'active' : false,
          takesLeads: c ? c.lead_eligible !== false : false,
          online: !!lastSeen && pr?.status === 'online' && now - Date.parse(lastSeen) < 2 * 60_000,
          lastSeen,
        };
      });

    // Pending list for one caller (open requests, priority + oldest first).
    let pending: unknown[] | undefined;
    if (caller) {
      const { data, error } = await admin
        .from('callback_requests')
        .select('id, status, priority, requested_at, scheduled_for, no_answer_count, conversation_id, contacts(name, phone)')
        .eq('account_id', accountId)
        .eq('assigned_caller_id', caller)
        .neq('status', 'done')
        .order('priority', { ascending: true }) // 'high' < 'normal'
        .order('requested_at', { ascending: true })
        .limit(PENDING_LIMIT);
      if (error) throw error;
      pending = (data ?? []).map((r) => {
        const c = (Array.isArray(r.contacts) ? r.contacts[0] : r.contacts) as { name?: string; phone?: string } | null;
        return { ...r, contacts: undefined, name: c?.name ?? null, phone: c?.phone ?? null };
      });
    }

    return NextResponse.json({ from: F, to: T, team: result.team, teamOpen: result.teamOpen, callers: rows, ...(pending ? { pending } : {}) });
  } catch (error) {
    return toErrorResponse(error);
  }
}

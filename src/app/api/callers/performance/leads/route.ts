// ============================================================
// GET /api/callers/performance/leads?metric=<column>&from=<ISO>&to=<ISO>
//     [&caller=<user id>]
// The leads behind one Caller report number, for its CSV download.
//   Activity (in [from, to), by who did it): calls, reached, noAnswer,
//     completed, notes, links — one row per caller + lead, with how many
//     times (so the times add up to the number on screen).
//   paid (conversions in range), received (requests given in range).
//   Right now: open, notCalled, priority, waiting2h, callDue.
// Without `caller`: every caller (the column total). Same access as the
// Caller report. Column rules are shared with the counts (EVENT_METRICS /
// OPEN_METRICS in lib/callers/performance).
// ============================================================

import { NextResponse } from 'next/server';

import { toErrorResponse } from '@/lib/auth/account';
import { EVENT_METRICS, OPEN_METRICS } from '@/lib/callers/performance';
import { loadMetricLeads } from '@/lib/callers/performance-leads';
import { requireCallersAccess } from '@/lib/callers/server';

const DAY_MS = 864e5;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  try {
    const { admin, accountId } = await requireCallersAccess('view');
    const p = new URL(request.url).searchParams;
    const metric = p.get('metric') ?? '';
    const caller = p.get('caller');
    const from = new Date(p.get('from') ?? '');
    const to = new Date(p.get('to') ?? '');
    if (caller && !UUID_RE.test(caller)) return NextResponse.json({ error: 'Invalid caller' }, { status: 400 });
    const isEvent = Object.hasOwn(EVENT_METRICS, metric);
    const isOpen = Object.hasOwn(OPEN_METRICS, metric);
    if (!isEvent && !isOpen && metric !== 'paid' && metric !== 'received') return NextResponse.json({ error: 'Unknown column' }, { status: 400 });
    if (!isOpen && (isNaN(from.getTime()) || isNaN(to.getTime()) || from >= to || to.getTime() - from.getTime() > 400 * DAY_MS)) {
      return NextResponse.json({ error: 'Pick a valid date range (up to 1 year)' }, { status: 400 });
    }
    const F = isOpen ? '' : from.toISOString();
    const T = isOpen ? '' : to.toISOString();
    const rows = await loadMetricLeads(admin, accountId, { metric, caller, from: F, to: T });
    return NextResponse.json({ metric, rows });
  } catch (error) {
    return toErrorResponse(error);
  }
}

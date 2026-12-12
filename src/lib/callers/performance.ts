// ============================================================
// Caller performance (Caller report page). Pure: the API loads rows, this
// counts them per caller and per local day.
//
// Activity in the range comes from callback_events — every Called / No
// answer / Done / note / payment link is stored with who did it and when:
//   calls made = Called + No answer marks;  reached = Called;
//   completed  = Done marks.
// "Open now" numbers are a snapshot of current callback requests.
// ============================================================

export interface PerfEvent {
  callback_id: string;
  kind: 'status' | 'note' | 'payment_link' | string;
  value: string | null;
  actor_id: string | null;
  created_at: string;
}

export interface PerfRequest {
  id: string;
  assigned_caller_id: string | null;
  status: string;
  priority: string | null;
  requested_at: string;
  scheduled_for: string | null;
}

export interface Counts {
  calls: number;
  reached: number;
  noAnswer: number;
  completed: number;
  notes: number;
  links: number;
  paid: number;
  /** Requests that reached this caller in the range. */
  received: number;
  /** Different people they marked Called / No answer. */
  people: number;
}

export interface OpenNow {
  open: number;
  notCalled: number;
  priority: number;
  waiting2h: number;
  callDue: number;
}

export interface CallerRow {
  callerId: string;
  totals: Counts;
  open: OpenNow;
  /** Median minutes from request to the first call, for requests received in the range. */
  firstCallMedianMin: number | null;
  daily: ({ date: string } & Counts)[];
}

export const emptyCounts = (): Counts => ({ calls: 0, reached: 0, noAnswer: 0, completed: 0, notes: 0, links: 0, paid: 0, received: 0, people: 0 });
const emptyOpen = (): OpenNow => ({ open: 0, notCalled: 0, priority: 0, waiting2h: 0, callDue: 0 });

// One rule per column — shared by the counts and the per-column lead CSVs
// (/api/callers/performance/leads), so a download always matches its number.
export const EVENT_METRICS = {
  calls: (e: Pick<PerfEvent, 'kind' | 'value'>) => e.kind === 'status' && (e.value === 'called' || e.value === 'no_answer'),
  reached: (e: Pick<PerfEvent, 'kind' | 'value'>) => e.kind === 'status' && e.value === 'called',
  noAnswer: (e: Pick<PerfEvent, 'kind' | 'value'>) => e.kind === 'status' && e.value === 'no_answer',
  completed: (e: Pick<PerfEvent, 'kind' | 'value'>) => e.kind === 'status' && e.value === 'done',
  notes: (e: Pick<PerfEvent, 'kind' | 'value'>) => e.kind === 'note',
  links: (e: Pick<PerfEvent, 'kind' | 'value'>) => e.kind === 'payment_link',
} as const;
export type EventMetric = keyof typeof EVENT_METRICS;

export const OPEN_METRICS = {
  open: () => true,
  notCalled: (q: PerfRequest) => q.status === 'new',
  priority: (q: PerfRequest) => q.priority === 'high',
  waiting2h: (q: PerfRequest, now: number) => q.status === 'new' && now - Date.parse(q.requested_at) > 2 * 3600e3,
  callDue: (q: PerfRequest, now: number) => !!q.scheduled_for && Date.parse(q.scheduled_for) <= now,
} as const;
export type OpenMetric = keyof typeof OPEN_METRICS;

/** Local YYYY-MM-DD for a viewer `offsetMin` minutes from UTC (Date#getTimezoneOffset). */
export function localDay(iso: string, offsetMin: number): string {
  return new Date(Date.parse(iso) - offsetMin * 60_000).toISOString().slice(0, 10);
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

export function computePerformance(input: {
  callerIds: string[];
  /** Events in [from, to). */
  events: PerfEvent[];
  /** Requests received in [from, to) (for "received"). */
  received: PerfRequest[];
  /** First Called / No answer time per callback (any time), for first-call speed. */
  firstCallAt: Map<string, string>;
  /** Every open request now. */
  open: PerfRequest[];
  /** Conversions in [from, to). */
  conversions: { caller_id: string | null; converted_at: string }[];
  tz: number;
  now: number;
}): { callers: CallerRow[]; team: Counts; teamOpen: OpenNow } {
  const ids = new Set(input.callerIds);
  // Anyone who did callback work in the range shows too (e.g. an admin calling).
  for (const e of input.events) if (e.actor_id) ids.add(e.actor_id);

  const rows = new Map<string, CallerRow & { _days: Map<string, { date: string } & Counts>; _people: Set<string>; _dayPeople: Map<string, Set<string>> }>();
  const row = (id: string) => {
    let r = rows.get(id);
    if (!r) {
      r = { callerId: id, totals: emptyCounts(), open: emptyOpen(), firstCallMedianMin: null, daily: [], _days: new Map(), _people: new Set(), _dayPeople: new Map() };
      rows.set(id, r);
    }
    return r;
  };
  for (const id of ids) row(id);

  const day = (r: ReturnType<typeof row>, date: string) => {
    let d = r._days.get(date);
    if (!d) {
      d = { date, ...emptyCounts() };
      r._days.set(date, d);
    }
    return d;
  };
  const bump = (id: string, iso: string, key: keyof Counts) => {
    const r = row(id);
    r.totals[key]++;
    day(r, localDay(iso, input.tz))[key]++;
  };

  // Who each callback belongs to (for people counts per caller).
  for (const e of input.events) {
    if (!e.actor_id) continue;
    if (EVENT_METRICS.calls(e)) {
      bump(e.actor_id, e.created_at, 'calls');
      bump(e.actor_id, e.created_at, EVENT_METRICS.reached(e) ? 'reached' : 'noAnswer');
      const r = row(e.actor_id);
      r._people.add(e.callback_id);
      const date = localDay(e.created_at, input.tz);
      const set = r._dayPeople.get(date) ?? new Set<string>();
      set.add(e.callback_id);
      r._dayPeople.set(date, set);
    } else if (EVENT_METRICS.completed(e)) bump(e.actor_id, e.created_at, 'completed');
    else if (EVENT_METRICS.notes(e)) bump(e.actor_id, e.created_at, 'notes');
    else if (EVENT_METRICS.links(e)) bump(e.actor_id, e.created_at, 'links');
  }

  const waits = new Map<string, number[]>();
  for (const q of input.received) {
    if (!q.assigned_caller_id) continue;
    bump(q.assigned_caller_id, q.requested_at, 'received');
    const first = input.firstCallAt.get(q.id);
    if (first) {
      const min = Math.max(0, Math.round((Date.parse(first) - Date.parse(q.requested_at)) / 60_000));
      waits.set(q.assigned_caller_id, [...(waits.get(q.assigned_caller_id) ?? []), min]);
    }
  }
  for (const c of input.conversions) if (c.caller_id) bump(c.caller_id, c.converted_at, 'paid');

  const teamOpen = emptyOpen();
  for (const q of input.open) {
    const targets = q.assigned_caller_id ? [row(q.assigned_caller_id).open, teamOpen] : [teamOpen];
    for (const o of targets) for (const k of Object.keys(OPEN_METRICS) as OpenMetric[]) if (OPEN_METRICS[k](q, input.now)) o[k]++;
  }

  const team = emptyCounts();
  const callers: CallerRow[] = [];
  for (const r of rows.values()) {
    r.totals.people = r._people.size;
    for (const [date, set] of r._dayPeople) day(r, date).people = set.size;
    r.firstCallMedianMin = median(waits.get(r.callerId) ?? []);
    r.daily = [...r._days.values()].sort((a, b) => b.date.localeCompare(a.date));
    for (const k of Object.keys(team) as (keyof Counts)[]) team[k] += r.totals[k];
    callers.push({ callerId: r.callerId, totals: r.totals, open: r.open, firstCallMedianMin: r.firstCallMedianMin, daily: r.daily });
  }
  callers.sort((a, b) => b.totals.calls - a.totals.calls || b.open.open - a.open.open);
  return { callers, team, teamOpen };
}

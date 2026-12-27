'use client';

// Caller report: how each caller worked in the chosen dates (calls made,
// reached, no answer, completed, notes, payment links, paid) and what is
// still open right now. Tap a caller for their day-by-day and pending list.

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { formatDistanceToNow } from 'date-fns';
import {
  AlarmClock,
  ArrowDownUp,
  BadgeCheck,
  CheckCircle2,
  Download,
  Flame,
  Info,
  Loader2,
  MessageSquare,
  PhoneCall,
  PhoneMissed,
  PhoneOutgoing,
  RefreshCw,
} from 'lucide-react';

import { Button, buttonVariants } from '@/components/ui/button';
import { Hint } from '@/components/ui/hint';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { DateRangePicker, downloadCsv, presetRange, rangeText, type DateRange } from '@/components/insights/date-range-picker';
import type { CallerRow, Counts, OpenNow } from '@/lib/callers/performance';
import type { LeadRow } from '@/lib/callers/performance-leads';
import { cn } from '@/lib/utils';
import { cachedGet, rangeKey } from '@/lib/cache/request-cache';

type Row = CallerRow & { name: string; isCaller: boolean; active: boolean; takesLeads: boolean; online: boolean; lastSeen: string | null };
interface Data {
  team: Counts;
  teamOpen: OpenNow;
  callers: Row[];
}
interface Pending {
  id: string;
  status: string;
  priority: string | null;
  requested_at: string;
  scheduled_for: string | null;
  no_answer_count: number | null;
  conversation_id: string | null;
  name: string | null;
  phone: string | null;
}

type SortKey = 'calls' | 'reached' | 'noAnswer' | 'completed' | 'paid' | 'open' | 'priority';

const COLS: { key: SortKey | 'notes' | 'links' | 'received'; label: string; hint: string }[] = [
  { key: 'calls', label: 'Calls made', hint: 'Every call attempt marked in these dates: Called + No answer.' },
  { key: 'reached', label: 'Reached', hint: 'Calls where they spoke to the person (marked Called).' },
  { key: 'noAnswer', label: 'No answer', hint: 'Calls where the person did not pick up.' },
  { key: 'completed', label: 'Completed', hint: 'Requests they marked Done.' },
  { key: 'notes', label: 'Notes', hint: 'Notes written about calls.' },
  { key: 'links', label: 'Pay links', hint: 'Payment links they sent on WhatsApp.' },
  { key: 'paid', label: 'Paid', hint: 'Their leads who paid in these dates.' },
  { key: 'received', label: 'New requests', hint: 'New callback requests given to them in these dates.' },
];

type LeadMetric = (typeof COLS)[number]['key'] | 'open' | 'notCalled' | 'priority' | 'waiting2h' | 'callDue';
const ACTIVITY = new Set<LeadMetric>(['calls', 'reached', 'noAnswer', 'completed', 'notes', 'links']);
const RIGHT_NOW = new Set<LeadMetric>(['open', 'notCalled', 'priority', 'waiting2h', 'callDue']);
const STATUS_TEXT: Record<string, string> = { new: 'Not called yet', called: 'Called', no_answer: 'No answer', done: 'Done', paid: 'Paid' };
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '');

const num = (n: number) => n.toLocaleString('en-IN');
const mins = (m: number | null) => (m === null ? '—' : m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 6) / 10} h` : `${Math.round(m / 144) / 10} days`);
const dayLabel = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });

export default function CallerReportPage() {
  const [range, setRange] = useState<DateRange>(() => presetRange('today'));
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<SortKey>('calls');
  const [openId, setOpenId] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending[] | null>(null);

  const params = useCallback(
    (r: DateRange, caller?: string) =>
      new URLSearchParams({ from: r.from.toISOString(), to: r.to.toISOString(), tz: String(new Date().getTimezoneOffset()), ...(caller ? { caller } : {}) }).toString(),
    []
  );

  const load = useCallback(
    async (r: DateRange, cache = false) => {
      setLoading(true);
      setError(null);
      try {
        const res = await cachedGet(`/api/callers/performance?${params(r)}`, { freshMs: 180_000, cache, key: `report|${rangeKey(r.from, r.to)}`, onStale: setData });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json?.error || `Could not load (${res.status})`);
        setData(json);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not load');
      } finally {
        setLoading(false);
      }
    },
    [params]
  );

  useEffect(() => {
    void load(range, true);
  }, [range, load]);

  // Pending list for the opened caller.
  useEffect(() => {
    if (!openId) return;
    let alive = true;
    setPending(null);
    void fetch(`/api/callers/performance?${params(range, openId)}`)
      .then((r) => r.json())
      .then((j) => alive && setPending(j.pending ?? []))
      .catch(() => alive && setPending([]));
    return () => {
      alive = false;
    };
  }, [openId, range, params]);

  const rows = useMemo(() => {
    const val = (r: Row) => (sort === 'open' ? r.open.open : sort === 'priority' ? r.open.priority : r.totals[sort]);
    // Callers first; admins only when they did callback work.
    return [...(data?.callers ?? [])].filter((r) => r.isCaller || r.totals.calls > 0).sort((a, b) => val(b) - val(a) || a.name.localeCompare(b.name));
  }, [data, sort]);

  // Team day × caller (calls made).
  const teamDaily = useMemo(() => {
    const dates = new Set<string>();
    for (const r of rows) for (const d of r.daily) dates.add(d.date);
    const callers = rows.filter((r) => r.totals.calls > 0);
    return {
      callers,
      days: [...dates].sort((a, b) => b.localeCompare(a)).map((date) => ({
        date,
        cells: callers.map((c) => c.daily.find((d) => d.date === date)?.calls ?? 0),
      })),
    };
  }, [rows]);

  const current = rows.find((r) => r.callerId === openId) ?? null;
  const t = data?.team;
  const o = data?.teamOpen;

  function exportCallers() {
    downloadCsv(
      [
        ['Caller', 'Calls made', 'Reached', 'No answer', 'Completed', 'Notes', 'Payment links', 'Paid', 'New requests', 'Time to first call (median min)', 'Open now', 'Not called yet', 'Priority pending', 'Waiting 2h+', 'Call time passed'],
        ...rows.map((r) => [
          r.name,
          r.totals.calls,
          r.totals.reached,
          r.totals.noAnswer,
          r.totals.completed,
          r.totals.notes,
          r.totals.links,
          r.totals.paid,
          r.totals.received,
          r.firstCallMedianMin ?? '',
          r.open.open,
          r.open.notCalled,
          r.open.priority,
          r.open.waiting2h,
          r.open.callDue,
        ]),
      ],
      `caller-report-${range.from.toISOString().slice(0, 10)}.csv`
    );
  }
  function exportDaily(r?: Row) {
    const list = r ? [r] : rows;
    downloadCsv(
      [
        ['Date', 'Caller', 'Calls made', 'People called', 'Reached', 'No answer', 'Completed', 'Notes', 'Payment links', 'Paid', 'New requests'],
        ...list.flatMap((c) => c.daily.map((d) => [d.date, c.name, d.calls, d.people, d.reached, d.noAnswer, d.completed, d.notes, d.links, d.paid, d.received])),
      ],
      `caller-daily-${r ? r.name.replace(/\W+/g, '-') + '-' : ''}${range.from.toISOString().slice(0, 10)}.csv`
    );
  }

  // CSV of the leads behind one number (one caller) or a whole column (every caller).
  const [busyCsv, setBusyCsv] = useState<string | null>(null);
  async function exportLeads(metric: LeadMetric, label: string, caller?: Row) {
    const id = `${metric}:${caller?.callerId ?? 'all'}`;
    if (busyCsv) return;
    setBusyCsv(id);
    try {
      const q = new URLSearchParams({ metric, from: range.from.toISOString(), to: range.to.toISOString(), ...(caller ? { caller: caller.callerId } : {}) });
      const res = await fetch(`/api/callers/performance/leads?${q}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || `Could not download (${res.status})`);
      const names = new Map((data?.callers ?? []).map((r) => [r.callerId, r.name]));
      const activity = ACTIVITY.has(metric);
      const detail = metric === 'notes' ? 'Note' : metric === 'links' ? 'Payment link' : metric === 'paid' ? 'Amount' : null;
      const atLabel = activity ? 'Last time (in these dates)' : metric === 'paid' ? 'Paid on' : 'Requested at';
      downloadCsv(
        [
          ['Caller', 'Lead name', 'Phone', ...(activity ? ['Times (in these dates)'] : []), atLabel, 'Status now', 'Priority', ...(activity ? ['Requested at'] : []), 'Call time', ...(detail ? [detail] : [])],
          ...(json.rows as LeadRow[]).map((r) => [
            names.get(r.callerId) ?? 'Former member',
            r.name ?? '',
            r.phone ?? '',
            ...(activity ? [r.times] : []),
            when(r.at),
            r.status ? (STATUS_TEXT[r.status] ?? r.status) : '',
            r.priority === 'high' ? 'Priority' : r.priority ? 'Normal' : '',
            ...(activity ? [when(r.requestedAt)] : []),
            when(r.scheduledFor),
            ...(detail ? [r.detail ?? ''] : []),
          ]),
        ],
        `${(caller ? caller.name : 'all-callers').replace(/\W+/g, '-')}-${label.replace(/\W+/g, '-').toLowerCase()}-${RIGHT_NOW.has(metric) ? 'now' : range.from.toISOString().slice(0, 10)}.csv`
      );
    } catch (e) {
      window.alert(e instanceof Error ? e.message : 'Could not download');
    } finally {
      setBusyCsv(null);
    }
  }
  const ColCsv = ({ metric, label }: { metric: LeadMetric; label: string }) => (
    <button
      type="button"
      title={`Download ${label} leads for all callers (CSV)`}
      aria-label={`Download ${label} leads for all callers`}
      onClick={() => void exportLeads(metric, label)}
      disabled={!!busyCsv}
      className="ml-1 inline-flex align-middle text-muted-foreground/70 hover:text-foreground disabled:opacity-40"
    >
      {busyCsv === `${metric}:all` ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
    </button>
  );
  /** A number that downloads its leads; the click doesn't open the caller panel. */
  const CsvNum = ({ metric, label, r, children, className }: { metric: LeadMetric; label: string; r: Row; children: React.ReactNode; className?: string }) => (
    <button
      type="button"
      title={`Download ${r.name}'s ${label} leads (CSV)`}
      onClick={(e) => {
        e.stopPropagation();
        void exportLeads(metric, label, r);
      }}
      disabled={!!busyCsv}
      className={cn('group/csv inline-flex items-center gap-1 rounded hover:underline disabled:opacity-60', className)}
    >
      {busyCsv === `${metric}:${r.callerId}` ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3 opacity-0 group-hover/csv:opacity-60" />}
      {children}
    </button>
  );

  const SortBtn = ({ k, children }: { k: SortKey; children: React.ReactNode }) => (
    <button type="button" onClick={() => setSort(k)} className={cn('inline-flex items-center gap-1', sort === k ? 'text-foreground' : 'hover:text-foreground')}>
      {children}
      {sort === k && <ArrowDownUp className="h-3 w-3" />}
    </button>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Caller report</h1>
          <p className="mt-1 text-sm text-muted-foreground">How each caller worked, and what is still waiting for them.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => void load(range)} disabled={loading}>
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} /> Refresh
          </Button>
          <Button variant="outline" size="sm" onClick={exportCallers} disabled={!rows.length}>
            <Download className="h-3.5 w-3.5" /> Callers CSV
          </Button>
          <Button variant="outline" size="sm" onClick={() => exportDaily()} disabled={!rows.length}>
            <Download className="h-3.5 w-3.5" /> Day-by-day CSV
          </Button>
        </div>
      </div>

      <DateRangePicker value={range} onChange={setRange} busy={loading} />

      {error ? (
        <div className="flex h-48 flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-border">
          <p className="text-sm text-rose-600 dark:text-rose-400">{error}</p>
          <Button variant="outline" size="sm" onClick={() => void load(range)}>
            Try again
          </Button>
        </div>
      ) : !data || !t || !o ? (
        <div className="flex h-48 items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      ) : (
        <div className={cn('space-y-6 transition-opacity', loading && 'opacity-60')}>
          {/* Team summary */}
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {[
              { label: 'Calls made', n: t.calls, icon: PhoneOutgoing, tone: 'text-primary', hint: 'All call attempts in these dates (Called + No answer).' },
              { label: 'Reached', n: t.reached, icon: PhoneCall, tone: 'text-sky-600 dark:text-sky-400', hint: 'Calls where the person picked up.' },
              { label: 'No answer', n: t.noAnswer, icon: PhoneMissed, tone: 'text-rose-600 dark:text-rose-400', hint: 'Calls not picked up.' },
              { label: 'Completed', n: t.completed, icon: CheckCircle2, tone: 'text-emerald-600 dark:text-emerald-400', hint: 'Requests marked Done in these dates.' },
              { label: 'Priority pending', n: o.priority, icon: Flame, tone: 'text-amber-600 dark:text-amber-400', hint: 'Right now: people who asked for a call and are not done yet.' },
              { label: 'Paid', n: t.paid, icon: BadgeCheck, tone: 'text-emerald-600 dark:text-emerald-400', hint: 'Leads who paid in these dates.' },
            ].map((c) => {
              const Icon = c.icon;
              return (
                <div key={c.label} className="rounded-2xl border border-border bg-card p-4">
                  <Hint text={c.hint}>
                    <span className="inline-flex cursor-help items-center gap-1.5 text-xs text-muted-foreground">
                      <Icon className={cn('h-4 w-4', c.tone)} /> {c.label} <Info className="h-3 w-3" />
                    </span>
                  </Hint>
                  <p className="mt-2 text-2xl font-bold text-foreground tabular-nums">{num(c.n)}</p>
                </div>
              );
            })}
          </div>
          <p className="-mt-3 text-xs text-muted-foreground">
            {rangeText(range)} · open right now: {num(o.open)} requests, {num(o.notCalled)} not called yet, {num(o.waiting2h)} waiting 2h+.
          </p>

          {/* Per caller */}
          <section className="rounded-2xl border border-border bg-card p-5">
            <h2 className="font-semibold text-foreground">Callers</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Tap a caller to see their day-by-day and the people still waiting for them. Tap a column name to sort. Tap a number to download those leads (CSV); the{' '}
              <Download className="inline h-3 w-3" /> next to a column name downloads it for all callers.
            </p>
            <div className="mt-4 overflow-x-auto rounded-xl border border-border">
              <table className="w-full min-w-[900px] text-sm">
                <thead className="bg-muted/50 text-xs text-muted-foreground">
                  <tr>
                    <th className="sticky left-0 bg-muted/50 px-3 py-2 text-left font-medium">Caller</th>
                    {COLS.map((c) => (
                      <th key={c.key} className="px-3 py-2 text-right font-medium">
                        <Hint text={c.hint}>
                          <span className="cursor-help">
                            {c.key === 'notes' || c.key === 'links' || c.key === 'received' ? c.label : <SortBtn k={c.key}>{c.label}</SortBtn>}
                          </span>
                        </Hint>
                        <ColCsv metric={c.key} label={c.label} />
                      </th>
                    ))}
                    <th className="px-3 py-2 text-right font-medium">
                      <Hint text="Right now: open requests (New, Called, No answer) assigned to them.">
                        <span className="cursor-help">
                          <SortBtn k="open">Open now</SortBtn>
                        </span>
                      </Hint>
                      <ColCsv metric="open" label="Open now" />
                    </th>
                    <th className="px-3 py-2 text-left font-medium">
                      <SortBtn k="priority">Needs attention</SortBtn>
                      <span className="ml-2 inline-flex items-center gap-1.5 font-normal">
                        <span title="Priority leads, all callers">
                          <Flame className="inline h-3 w-3 text-amber-500" />
                          <ColCsv metric="priority" label="Priority" />
                        </span>
                        <span title="Waiting 2h+, all callers">
                          <AlarmClock className="inline h-3 w-3 text-rose-500" />
                          <ColCsv metric="waiting2h" label="Waiting 2h+" />
                        </span>
                        <span title="Call time passed, all callers">
                          <span className="text-sky-600">⏱</span>
                          <ColCsv metric="callDue" label="Call time passed" />
                        </span>
                      </span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.length === 0 && (
                    <tr>
                      <td colSpan={COLS.length + 3} className="px-3 py-10 text-center text-muted-foreground">
                        No callers yet.
                      </td>
                    </tr>
                  )}
                  {rows.map((r) => (
                    <tr key={r.callerId} className="cursor-pointer hover:bg-muted/30" onClick={() => setOpenId(r.callerId)}>
                      <td className="sticky left-0 bg-card px-3 py-2.5">
                        <div className="flex items-center gap-2">
                          <span className={cn('h-2 w-2 shrink-0 rounded-full', r.online ? 'bg-emerald-500' : 'bg-muted-foreground/30')} title={r.online ? 'Online now' : 'Offline'} />
                          <div className="min-w-0">
                            <p className="truncate font-medium text-foreground">{r.name}</p>
                            <p className="text-[11px] text-muted-foreground">
                              {!r.isCaller ? 'Admin' : !r.active ? 'Inactive' : r.takesLeads ? 'Taking leads' : 'No new leads'}
                              {!r.online && r.lastSeen ? ` · seen ${formatDistanceToNow(new Date(r.lastSeen), { addSuffix: true })}` : ''}
                            </p>
                          </div>
                        </div>
                      </td>
                      {COLS.map((c) => {
                        const v = r.totals[c.key as keyof Counts];
                        return (
                          <td
                            key={c.key}
                            className={cn(
                              'px-3 py-2.5 text-right tabular-nums',
                              v === 0 ? 'text-muted-foreground/50' : c.key === 'calls' ? 'font-semibold text-foreground' : c.key === 'paid' || c.key === 'completed' ? 'text-emerald-700 dark:text-emerald-400' : 'text-foreground'
                            )}
                          >
                            {v > 0 ? (
                              <CsvNum metric={c.key} label={c.label} r={r}>
                                {num(v)}
                              </CsvNum>
                            ) : (
                              num(v)
                            )}
                          </td>
                        );
                      })}
                      <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-foreground">
                        {r.open.open > 0 ? (
                          <CsvNum metric="open" label="Open now" r={r}>
                            {num(r.open.open)}
                          </CsvNum>
                        ) : (
                          num(r.open.open)
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap gap-1">
                          {r.open.priority > 0 && (
                            <CsvNum metric="priority" label="Priority" r={r} className="rounded-full bg-amber-500 px-2 py-0.5 text-[11px] font-semibold text-white">
                              <Flame className="h-3 w-3" /> {r.open.priority} priority
                            </CsvNum>
                          )}
                          {r.open.waiting2h > 0 && (
                            <CsvNum metric="waiting2h" label="Waiting 2h+" r={r} className="rounded-full bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium text-rose-700 dark:text-rose-300">
                              <AlarmClock className="h-3 w-3" /> {r.open.waiting2h} waiting 2h+
                            </CsvNum>
                          )}
                          {r.open.callDue > 0 && (
                            <CsvNum metric="callDue" label="Call time passed" r={r} className="rounded-full bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-300">
                              {r.open.callDue} call time passed
                            </CsvNum>
                          )}
                          {r.open.priority + r.open.waiting2h + r.open.callDue === 0 && <span className="text-[11px] text-muted-foreground">All good</span>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Team day by day */}
          {teamDaily.days.length > 0 && (
            <section className="rounded-2xl border border-border bg-card p-5">
              <h2 className="font-semibold text-foreground">Calls made per day</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">Who called how many people each day (Called + No answer).</p>
              <div className="mt-4 overflow-x-auto rounded-xl border border-border">
                <table className="w-full min-w-[480px] text-sm">
                  <thead className="bg-muted/50 text-xs text-muted-foreground">
                    <tr>
                      <th className="sticky left-0 bg-muted/50 px-3 py-2 text-left font-medium">Date</th>
                      {teamDaily.callers.map((c) => (
                        <th key={c.callerId} className="px-3 py-2 text-right font-medium">
                          {c.name.split(' ')[0]}
                        </th>
                      ))}
                      <th className="px-3 py-2 text-right font-semibold text-foreground">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {teamDaily.days.map((d) => (
                      <tr key={d.date} className="hover:bg-muted/30">
                        <td className="sticky left-0 bg-card px-3 py-2 whitespace-nowrap">{dayLabel(d.date)}</td>
                        {d.cells.map((n, i) => (
                          <td key={i} className={cn('px-3 py-2 text-right tabular-nums', n ? 'text-foreground' : 'text-muted-foreground/50')}>
                            {n}
                          </td>
                        ))}
                        <td className="px-3 py-2 text-right font-semibold tabular-nums">{d.cells.reduce((s, n) => s + n, 0)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}

      {/* One caller */}
      <Sheet open={!!openId} onOpenChange={(v) => !v && setOpenId(null)}>
        <SheetContent side="right" className="w-full gap-0 overflow-y-auto p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
          {current && (
            <>
              <SheetHeader className="border-b border-border bg-gradient-to-br from-primary/10 via-transparent to-transparent p-5">
                <SheetTitle className="flex items-center gap-2 text-lg">
                  <span className={cn('h-2.5 w-2.5 rounded-full', current.online ? 'bg-emerald-500' : 'bg-muted-foreground/30')} />
                  {current.name}
                </SheetTitle>
                <SheetDescription>
                  {rangeText(range)} · time to first call: <b className="text-foreground">{mins(current.firstCallMedianMin)}</b>
                </SheetDescription>
                <div className="mt-3 grid grid-cols-4 gap-2 text-center">
                  {[
                    ['Calls', current.totals.calls],
                    ['Reached', current.totals.reached],
                    ['Completed', current.totals.completed],
                    ['Paid', current.totals.paid],
                  ].map(([l, n]) => (
                    <div key={l as string} className="rounded-xl bg-background/70 p-2">
                      <p className="text-lg font-bold tabular-nums text-foreground">{num(n as number)}</p>
                      <p className="text-[11px] text-muted-foreground">{l}</p>
                    </div>
                  ))}
                </div>
              </SheetHeader>

              <div className="space-y-6 p-5">
                <section>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-foreground">Day by day</h3>
                    <Button variant="ghost" size="sm" onClick={() => exportDaily(current)} disabled={!current.daily.length}>
                      <Download className="h-3.5 w-3.5" /> CSV
                    </Button>
                  </div>
                  {current.daily.length === 0 ? (
                    <p className="py-6 text-center text-sm text-muted-foreground">No activity in these dates.</p>
                  ) : (
                    <div className="mt-2 overflow-x-auto rounded-xl border border-border">
                      <table className="w-full text-sm">
                        <thead className="bg-muted/50 text-xs text-muted-foreground">
                          <tr>
                            <th className="px-2.5 py-2 text-left font-medium">Date</th>
                            <th className="px-2.5 py-2 text-right font-medium">Calls</th>
                            <th className="px-2.5 py-2 text-right font-medium">Reached</th>
                            <th className="px-2.5 py-2 text-right font-medium">No ans.</th>
                            <th className="px-2.5 py-2 text-right font-medium">Done</th>
                            <th className="px-2.5 py-2 text-right font-medium">Notes</th>
                            <th className="px-2.5 py-2 text-right font-medium">Paid</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                          {current.daily.map((d) => (
                            <tr key={d.date}>
                              <td className="px-2.5 py-1.5 whitespace-nowrap">{dayLabel(d.date)}</td>
                              <td className="px-2.5 py-1.5 text-right font-semibold tabular-nums">{d.calls}</td>
                              <td className="px-2.5 py-1.5 text-right tabular-nums">{d.reached}</td>
                              <td className="px-2.5 py-1.5 text-right tabular-nums">{d.noAnswer}</td>
                              <td className="px-2.5 py-1.5 text-right tabular-nums">{d.completed}</td>
                              <td className="px-2.5 py-1.5 text-right tabular-nums">{d.notes}</td>
                              <td className="px-2.5 py-1.5 text-right tabular-nums">{d.paid}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                <section>
                  <h3 className="text-sm font-semibold text-foreground">
                    Waiting for {current.name.split(' ')[0]} now ({num(current.open.open)})
                  </h3>
                  <p className="text-xs text-muted-foreground">Priority first, then the oldest.</p>
                  {pending === null ? (
                    <div className="flex justify-center py-6">
                      <Loader2 className="h-5 w-5 animate-spin text-primary" />
                    </div>
                  ) : pending.length === 0 ? (
                    <p className="py-6 text-center text-sm text-muted-foreground">Nothing waiting. 🎉</p>
                  ) : (
                    <ul className="mt-2 divide-y divide-border rounded-xl border border-border">
                      {pending.map((p) => (
                        <li key={p.id} className="flex items-center gap-2 px-3 py-2">
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-foreground">
                              {p.priority === 'high' && <Flame className="mr-1 inline h-3.5 w-3.5 text-amber-500" />}
                              {p.name || p.phone || 'Unknown'}
                            </p>
                            <p className="text-[11px] text-muted-foreground">
                              {p.status === 'new' ? 'Not called yet' : p.status === 'no_answer' ? `No answer ×${p.no_answer_count ?? 1}` : 'Called — follow up'} · asked{' '}
                              {formatDistanceToNow(new Date(p.requested_at), { addSuffix: true })}
                            </p>
                          </div>
                          {p.phone && (
                            <a href={`tel:${p.phone}`} aria-label="Call" className={buttonVariants({ size: 'icon', variant: 'ghost' })}>
                              <PhoneOutgoing className="h-4 w-4" />
                            </a>
                          )}
                          {p.conversation_id && (
                            <Link href={`/inbox?c=${p.conversation_id}`} aria-label="Open chat" className={buttonVariants({ size: 'icon', variant: 'ghost' })}>
                              <MessageSquare className="h-4 w-4" />
                            </Link>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

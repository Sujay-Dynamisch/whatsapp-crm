'use client';

// Funnel: of the people who registered on the website in the chosen dates,
// how many got the confirmation, replied, tapped each journey button, got
// the payment link and paid. Every number is people, not messages.

import { useCallback, useEffect, useState } from 'react';
import {
  BadgeCheck,
  CheckCheck,
  CircleOff,
  CreditCard,
  Download,
  Info,
  Loader2,
  MessageSquareReply,
  MousePointerClick,
  Receipt,
  RefreshCw,
  UserPlus,
  UserX,
  XCircle,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Hint } from '@/components/ui/hint';
import { DateRangePicker, downloadCsv, presetRange, rangeText, type DateRange } from '@/components/insights/date-range-picker';
import type { FunnelResult } from '@/lib/insights/funnel';
import { cn } from '@/lib/utils';
import { cachedGet, rangeKey } from '@/lib/cache/request-cache';

interface LeadRow {
  name: string | null;
  phone: string | null;
  registered_at: string;
  confirmation: string;
  replied: boolean;
  buttons: string;
  payment_link_sent: boolean;
  payment_screenshot: boolean;
  paid: boolean;
}

const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);

export default function FunnelPage() {
  const [range, setRange] = useState<DateRange>(() => presetRange('30d'));
  const [data, setData] = useState<FunnelResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const query = (r: DateRange, leads = false) =>
    new URLSearchParams({ from: r.from.toISOString(), to: r.to.toISOString(), ...(leads ? { leads: '1' } : {}) }).toString();

  const load = useCallback(async (r: DateRange, cache = false) => {
    setLoading(true);
    setError(null);
    try {
      const res = await cachedGet(`/api/insights/funnel?${query(r)}`, { freshMs: 180_000, cache, key: `funnel|${rangeKey(r.from, r.to)}`, onStale: (j: { funnel: Parameters<typeof setData>[0] }) => setData(j.funnel) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || `Could not load (${res.status})`);
      setData(json.funnel);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(range, true);
  }, [range, load]);

  async function exportLeads() {
    setExporting(true);
    try {
      const res = await fetch(`/api/insights/funnel?${query(range, true)}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || 'Could not export');
      const yes = (b: boolean) => (b ? 'Yes' : 'No');
      downloadCsv(
        [
          ['Name', 'Phone', 'Registered', 'Confirmation', 'Replied', 'Buttons tapped', 'Payment link sent', 'Sent payment screenshot', 'Paid'],
          ...((json.leads ?? []) as LeadRow[]).map((l) => [
            l.name,
            l.phone,
            new Date(l.registered_at).toLocaleString(),
            l.confirmation,
            yes(l.replied),
            l.buttons,
            yes(l.payment_link_sent),
            yes(l.payment_screenshot),
            yes(l.paid),
          ]),
        ],
        `funnel-leads-${range.from.toISOString().slice(0, 10)}.csv`
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not export');
    } finally {
      setExporting(false);
    }
  }

  function exportSummary() {
    if (!data) return;
    const r = data.registered;
    downloadCsv(
      [
        ['Step', 'People', '% of registered'],
        ['Registered', r, 100],
        ['Confirmation sent', data.confirmationSent, pct(data.confirmationSent, r)],
        ['Confirmation delivered', data.confirmationDelivered, pct(data.confirmationDelivered, r)],
        ['Confirmation read', data.confirmationRead, pct(data.confirmationRead, r)],
        ['Replied at least once', data.replied, pct(data.replied, r)],
        ['Tapped any button', data.tappedAnyButton, pct(data.tappedAnyButton, r)],
        ...data.buttons.map((b) => [`Button: ${b.button}`, b.people, pct(b.people, r)]),
        ['Payment link sent', data.paymentLinkSent, pct(data.paymentLinkSent, r)],
        ['Sent payment screenshot', data.paymentScreenshot, pct(data.paymentScreenshot, r)],
        ['Paid', data.paid, pct(data.paid, r)],
        ['Not paid', data.notPaid, pct(data.notPaid, r)],
        ['Never replied', data.neverReplied, pct(data.neverReplied, r)],
        ['Opted out (STOP)', data.optedOut, pct(data.optedOut, r)],
      ],
      `funnel-summary-${range.from.toISOString().slice(0, 10)}.csv`
    );
  }

  const steps = data
    ? [
        { label: 'Registered', hint: 'People who registered for the webinar on the website in these dates.', n: data.registered, icon: UserPlus, bar: 'bg-primary' },
        { label: 'Got the confirmation', hint: 'The registration confirmation (with the webinar link) was sent to them on WhatsApp.', n: data.confirmationSent, icon: CheckCheck, bar: 'bg-sky-500', sub: `${data.confirmationDelivered} delivered · ${data.confirmationRead} read` },
        { label: 'Replied or tapped', hint: 'They wrote to us or tapped a button at least once.', n: data.replied, icon: MessageSquareReply, bar: 'bg-violet-500' },
        { label: 'Got the payment link', hint: 'The payment link was sent to them (they tapped Ready to Join, or a caller sent it).', n: data.paymentLinkSent, icon: CreditCard, bar: 'bg-amber-500' },
        { label: 'Paid', hint: 'Payment recorded, or tagged paid / customer.', n: data.paid, icon: BadgeCheck, bar: 'bg-emerald-500' },
      ]
    : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Funnel</h1>
          <p className="mt-1 text-sm text-muted-foreground">From registration to payment — how many people reach each step.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => void load(range)} disabled={loading}>
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} /> Refresh
          </Button>
          <Button variant="outline" size="sm" onClick={exportSummary} disabled={!data}>
            <Download className="h-3.5 w-3.5" /> Summary CSV
          </Button>
          <Button variant="outline" size="sm" onClick={() => void exportLeads()} disabled={!data?.registered || exporting}>
            {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />} Leads CSV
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
      ) : !data ? (
        <div className="flex h-48 items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      ) : data.registered === 0 ? (
        <div className="rounded-2xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
          No website registrations in {rangeText(range)}.
        </div>
      ) : (
        <div className={cn('space-y-6 transition-opacity', loading && 'opacity-60')}>
          {/* Steps */}
          <section className="rounded-2xl border border-border bg-card p-5">
            <h2 className="font-semibold text-foreground">Steps · {rangeText(range)}</h2>
            <ol className="mt-4 space-y-3">
              {steps.map((s) => {
                const Icon = s.icon;
                const p = pct(s.n, data.registered);
                return (
                  <li key={s.label} className="grid grid-cols-[minmax(0,11rem)_1fr_auto] items-center gap-3">
                    <Hint text={s.hint}>
                      <span className="inline-flex cursor-help items-center gap-2 text-sm font-medium text-foreground">
                        <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                        <span className="truncate">{s.label}</span>
                        <Info className="h-3 w-3 shrink-0 text-muted-foreground" />
                      </span>
                    </Hint>
                    <div>
                      <div className="h-7 overflow-hidden rounded-lg bg-muted">
                        <div className={cn('flex h-full items-center rounded-lg px-2 text-xs font-semibold text-white', s.bar)} style={{ width: `${Math.max(p, 2)}%` }}>
                          {p >= 8 ? `${p}%` : ''}
                        </div>
                      </div>
                      {s.sub && <p className="mt-0.5 text-[11px] text-muted-foreground">{s.sub}</p>}
                    </div>
                    <span className="w-20 text-right text-lg font-bold text-foreground tabular-nums">
                      {s.n.toLocaleString('en-IN')}
                      <span className="block text-[11px] font-normal text-muted-foreground">{p}%</span>
                    </span>
                  </li>
                );
              })}
            </ol>
          </section>

          {/* Outcomes */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {[
              { label: 'Paid', n: data.paid, icon: BadgeCheck, tone: 'text-emerald-600 dark:text-emerald-400', hint: 'Payment recorded, or tagged paid / customer.' },
              { label: 'Sent payment screenshot', n: data.paymentScreenshot, icon: Receipt, tone: 'text-teal-600 dark:text-teal-400', hint: 'Sent a payment screenshot on WhatsApp — check and record the payment if it is not yet marked paid.' },
              { label: 'Not paid', n: data.notPaid, icon: XCircle, tone: 'text-rose-600 dark:text-rose-400', hint: 'Registered but no payment recorded yet.' },
              { label: 'Never replied', n: data.neverReplied, icon: UserX, tone: 'text-slate-600 dark:text-slate-300', hint: 'Never wrote to us and never tapped any button.' },
              { label: 'Opted out (STOP)', n: data.optedOut, icon: CircleOff, tone: 'text-amber-600 dark:text-amber-400', hint: 'Asked us to stop messaging them.' },
            ].map((o) => {
              const Icon = o.icon;
              return (
                <div key={o.label} className="rounded-2xl border border-border bg-card p-4">
                  <Hint text={o.hint}>
                    <span className="inline-flex cursor-help items-center gap-1.5 text-xs text-muted-foreground">
                      <Icon className={cn('h-4 w-4', o.tone)} /> {o.label} <Info className="h-3 w-3" />
                    </span>
                  </Hint>
                  <p className="mt-2 text-2xl font-bold text-foreground tabular-nums">{o.n.toLocaleString('en-IN')}</p>
                  <p className="text-xs text-muted-foreground">{pct(o.n, data.registered)}% of registered</p>
                </div>
              );
            })}
          </div>

          {/* Buttons */}
          <section className="rounded-2xl border border-border bg-card p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="font-semibold text-foreground">Journey buttons</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  How many of these people tapped each button ({data.tappedAnyButton.toLocaleString('en-IN')} tapped at least one).
                </p>
              </div>
              <MousePointerClick className="h-5 w-5 shrink-0 text-muted-foreground" />
            </div>
            {data.buttons.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">No button taps yet.</p>
            ) : (
              <ul className="mt-4 space-y-2.5">
                {data.buttons.map((b) => {
                  const p = pct(b.people, data.registered);
                  return (
                    <li key={b.button} className="grid grid-cols-[minmax(0,12rem)_1fr_auto] items-center gap-3 text-sm">
                      <span className="truncate font-medium text-foreground">{b.button}</span>
                      <div className="h-2.5 overflow-hidden rounded-full bg-muted">
                        <div className="h-full rounded-full bg-primary" style={{ width: `${Math.max(p, 2)}%` }} />
                      </div>
                      <span className="w-28 text-right text-xs text-muted-foreground tabular-nums">
                        <b className="text-sm text-foreground">{b.people}</b> people · {p}%
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

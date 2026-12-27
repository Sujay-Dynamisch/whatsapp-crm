'use client';

// Message costs: what WhatsApp (Meta) charged for our messages, by day and
// type — the same numbers as WhatsApp Manager → Insights → Message pricing.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, Gift, Info, Loader2, Megaphone, MessageCircle, RefreshCw, Wallet } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Hint } from '@/components/ui/hint';
import { DateRangePicker, downloadCsv, presetRange, rangeText, type DateRange } from '@/components/insights/date-range-picker';
import { cn } from '@/lib/utils';
import { cachedGet, rangeKey } from '@/lib/cache/request-cache';

type Cat = 'MARKETING' | 'UTILITY' | 'AUTHENTICATION' | 'SERVICE' | 'OTHER';
interface Cell {
  messages: number;
  cost: number;
  free: number;
}
interface Data {
  currency: string;
  total: Cell;
  byCategory: Record<Cat, Cell>;
  daily: { date: string; total: Cell; byCategory: Record<Cat, Cell> }[];
}

const CATS: { key: Cat; label: string; hint: string; icon: typeof Wallet; tone: string; bar: string }[] = [
  {
    key: 'MARKETING',
    label: 'Marketing',
    hint: 'Offers and follow-ups (nurture messages, payment reminders sent as templates). The most expensive type.',
    icon: Megaphone,
    tone: 'bg-violet-500/15 text-violet-600 dark:text-violet-400',
    bar: 'bg-violet-500',
  },
  {
    key: 'UTILITY',
    label: 'Utility',
    hint: 'Updates the person expects: registration confirmation, webinar reminder, check-in. Cheaper than marketing.',
    icon: MessageCircle,
    tone: 'bg-sky-500/15 text-sky-600 dark:text-sky-400',
    bar: 'bg-sky-500',
  },
  {
    key: 'SERVICE',
    label: 'Replies (free)',
    hint: 'Messages we send within 24 hours after the person writes to us. WhatsApp does not charge for these.',
    icon: Gift,
    tone: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
    bar: 'bg-emerald-500',
  },
];

export default function MessageCostsPage() {
  const [range, setRange] = useState<DateRange>(() => presetRange('30d'));
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (r: DateRange, cache = false) => {
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams({ from: r.from.toISOString(), to: r.to.toISOString(), tz: String(new Date().getTimezoneOffset()) });
      const res = await cachedGet(`/api/insights/message-costs?${q}`, { freshMs: 180_000, cache, key: `costs|${rangeKey(r.from, r.to)}`, onStale: setData });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || `Could not load (${res.status})`);
      setData(json);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(range, true);
  }, [range, load]);

  const money = useMemo(() => {
    const f = new Intl.NumberFormat('en-IN', { style: 'currency', currency: data?.currency || 'INR', maximumFractionDigits: 2 });
    return (n: number) => f.format(n);
  }, [data?.currency]);
  const num = (n: number) => n.toLocaleString('en-IN');
  const maxDay = Math.max(1, ...(data?.daily ?? []).map((d) => d.total.cost));
  const paid = data ? data.total.messages - data.total.free : 0;

  function exportCsv() {
    if (!data) return;
    const head = ['Date', 'Marketing messages', 'Marketing cost', 'Utility messages', 'Utility cost', 'Free replies', 'Total messages', `Total cost (${data.currency})`];
    const rows = [...data.daily]
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((d) => [
        d.date,
        d.byCategory.MARKETING.messages,
        d.byCategory.MARKETING.cost,
        d.byCategory.UTILITY.messages,
        d.byCategory.UTILITY.cost,
        d.byCategory.SERVICE.messages,
        d.total.messages,
        d.total.cost,
      ]);
    const t = data.byCategory;
    rows.push(['TOTAL', t.MARKETING.messages, t.MARKETING.cost, t.UTILITY.messages, t.UTILITY.cost, t.SERVICE.messages, data.total.messages, data.total.cost]);
    downloadCsv([head, ...rows], `whatsapp-message-costs-${range.from.toISOString().slice(0, 10)}.csv`);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Message costs</h1>
          <p className="mt-1 text-sm text-muted-foreground">What WhatsApp charged for our messages. Same numbers as Meta&apos;s WhatsApp Manager.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => void load(range)} disabled={loading}>
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} /> Refresh
          </Button>
          <Button variant="outline" size="sm" onClick={exportCsv} disabled={!data?.daily.length}>
            <Download className="h-3.5 w-3.5" /> Export CSV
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
      ) : (
        <div className={cn('space-y-6 transition-opacity', loading && 'opacity-60')}>
          {/* Headline */}
          <div className="rounded-2xl border border-border bg-gradient-to-br from-primary/10 via-card to-card p-5 sm:p-6">
            <p className="text-sm text-muted-foreground">Total charged · {rangeText(range)}</p>
            <p className="mt-1 text-4xl font-bold tracking-tight text-foreground tabular-nums">{money(data.total.cost)}</p>
            <div className="mt-3 flex flex-wrap gap-2 text-xs">
              <span className="rounded-full bg-background/70 px-3 py-1 text-muted-foreground">{num(data.total.messages)} messages delivered</span>
              <span className="rounded-full bg-background/70 px-3 py-1 text-muted-foreground">{num(paid)} paid</span>
              <span className="rounded-full bg-emerald-500/10 px-3 py-1 text-emerald-700 dark:text-emerald-400">{num(data.total.free)} free</span>
              {paid > 0 && <span className="rounded-full bg-background/70 px-3 py-1 text-muted-foreground">avg {money(data.total.cost / paid)} per paid message</span>}
            </div>
          </div>

          {/* Per type */}
          <div className="grid gap-3 sm:grid-cols-3">
            {CATS.map((c) => {
              const cell = data.byCategory[c.key];
              const Icon = c.icon;
              const paidMsgs = cell.messages - cell.free;
              return (
                <div key={c.key} className="rounded-2xl border border-border bg-card p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className={cn('flex h-9 w-9 items-center justify-center rounded-xl', c.tone)}>
                      <Icon className="h-4 w-4" />
                    </span>
                    <Hint text={c.hint}>
                      <span className="inline-flex cursor-help items-center gap-1 text-xs text-muted-foreground">
                        {c.label} <Info className="h-3.5 w-3.5" />
                      </span>
                    </Hint>
                  </div>
                  <p className="mt-3 text-2xl font-bold text-foreground tabular-nums">{money(cell.cost)}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {num(cell.messages)} messages
                    {paidMsgs > 0 && cell.cost > 0 ? ` · ${money(cell.cost / paidMsgs)} each` : ''}
                  </p>
                </div>
              );
            })}
          </div>

          {/* Day by day */}
          <section className="rounded-2xl border border-border bg-card p-5">
            <h2 className="font-semibold text-foreground">Day by day</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">Cost of each day. The bar shows how the day compares; colours show the message type.</p>
            {data.daily.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">No messages in these dates.</p>
            ) : (
              <div className="mt-4 overflow-x-auto rounded-xl border border-border">
                <table className="w-full min-w-[640px] text-sm">
                  <thead className="bg-muted/50 text-xs text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">Date</th>
                      <th className="px-3 py-2 text-left font-medium">Cost</th>
                      <th className="px-3 py-2 text-right font-medium">Marketing</th>
                      <th className="px-3 py-2 text-right font-medium">Utility</th>
                      <th className="px-3 py-2 text-right font-medium">Free replies</th>
                      <th className="px-3 py-2 text-right font-semibold text-foreground">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {data.daily.map((d) => (
                      <tr key={d.date} className="hover:bg-muted/30">
                        <td className="px-3 py-2 whitespace-nowrap text-foreground">
                          {new Date(`${d.date}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}
                        </td>
                        <td className="w-[30%] px-3 py-2">
                          <div className="flex h-2.5 overflow-hidden rounded-full bg-muted" style={{ width: `${Math.max(3, (d.total.cost / maxDay) * 100)}%` }}>
                            {CATS.filter((c) => d.byCategory[c.key].cost > 0).map((c) => (
                              <span key={c.key} className={c.bar} style={{ width: `${(d.byCategory[c.key].cost / Math.max(d.total.cost, 0.01)) * 100}%` }} />
                            ))}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {money(d.byCategory.MARKETING.cost)}
                          <span className="block text-[11px] text-muted-foreground">{num(d.byCategory.MARKETING.messages)} msgs</span>
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {money(d.byCategory.UTILITY.cost)}
                          <span className="block text-[11px] text-muted-foreground">{num(d.byCategory.UTILITY.messages)} msgs</span>
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-emerald-700 dark:text-emerald-400">{num(d.byCategory.SERVICE.messages)}</td>
                        <td className="px-3 py-2 text-right font-semibold tabular-nums text-foreground">
                          {money(d.total.cost)}
                          <span className="block text-[11px] font-normal text-muted-foreground">{num(d.total.messages)} msgs</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <p className="text-xs text-muted-foreground">
            Approximate, as shown by Meta — the monthly invoice can differ slightly. Today&apos;s numbers can take a few hours to appear.
          </p>
        </div>
      )}
    </div>
  );
}

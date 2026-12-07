'use client';

// Date range for the Insights pages (Funnel, Message costs): one row of
// plain presets plus "Custom" with two date boxes. Ranges are local days,
// end exclusive ([from, to)).

import { useState } from 'react';
import { CalendarDays } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

export type RangePreset = 'today' | 'yesterday' | '7d' | '30d' | 'month' | 'last_month' | 'custom';

export interface DateRange {
  preset: RangePreset;
  from: Date;
  to: Date;
  label: string;
}

const PRESETS: { key: Exclude<RangePreset, 'custom'>; label: string }[] = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: '7d', label: 'Last 7 days' },
  { key: '30d', label: 'Last 30 days' },
  { key: 'month', label: 'This month' },
  { key: 'last_month', label: 'Last month' },
];

function midnight(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}
function addDays(d: Date, n: number): Date {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}
/** YYYY-MM-DD of a local date. */
export function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const fmt = (d: Date) => d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

export function presetRange(preset: Exclude<RangePreset, 'custom'>, now = new Date()): DateRange {
  const today = midnight(now);
  const tomorrow = addDays(today, 1);
  const label = PRESETS.find((p) => p.key === preset)!.label;
  switch (preset) {
    case 'today':
      return { preset, from: today, to: tomorrow, label };
    case 'yesterday':
      return { preset, from: addDays(today, -1), to: today, label };
    case '7d':
      return { preset, from: addDays(today, -6), to: tomorrow, label };
    case '30d':
      return { preset, from: addDays(today, -29), to: tomorrow, label };
    case 'month':
      return { preset, from: new Date(today.getFullYear(), today.getMonth(), 1), to: tomorrow, label };
    case 'last_month':
      return { preset, from: new Date(today.getFullYear(), today.getMonth() - 1, 1), to: new Date(today.getFullYear(), today.getMonth(), 1), label };
  }
}

export function customRange(fromYmd: string, toYmd: string): DateRange | null {
  const from = new Date(`${fromYmd}T00:00:00`);
  const last = new Date(`${toYmd}T00:00:00`);
  if (isNaN(from.getTime()) || isNaN(last.getTime()) || from > last) return null;
  return { preset: 'custom', from, to: addDays(last, 1), label: `${fmt(from)} – ${fmt(last)}` };
}

/** "1 Dec 2026 – 7 Dec 2026" for any range. */
export function rangeText(r: DateRange): string {
  return `${fmt(r.from)} – ${fmt(addDays(r.to, -1))}`;
}

export function DateRangePicker({ value, onChange, busy }: { value: DateRange; onChange: (r: DateRange) => void; busy?: boolean }) {
  const [showCustom, setShowCustom] = useState(value.preset === 'custom');
  const [from, setFrom] = useState(ymd(value.from));
  const [to, setTo] = useState(ymd(addDays(value.to, -1)));
  const custom = customRange(from, to);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1 rounded-2xl border border-border bg-muted/40 p-1">
        {PRESETS.map((p) => (
          <button
            key={p.key}
            type="button"
            disabled={busy}
            onClick={() => {
              setShowCustom(false);
              onChange(presetRange(p.key));
            }}
            className={cn(
              'rounded-xl px-3 py-1.5 text-xs font-medium transition-colors',
              value.preset === p.key && !showCustom ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            {p.label}
          </button>
        ))}
        <button
          type="button"
          disabled={busy}
          onClick={() => setShowCustom(true)}
          className={cn(
            'inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-medium transition-colors',
            showCustom || value.preset === 'custom' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
          )}
        >
          <CalendarDays className="h-3.5 w-3.5" /> Custom
        </button>
      </div>
      {showCustom && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (custom) onChange(custom);
          }}
        >
          <label className="space-y-1">
            <span className="block text-xs text-muted-foreground">From</span>
            <Input type="date" className="h-9 w-40" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="space-y-1">
            <span className="block text-xs text-muted-foreground">To</span>
            <Input type="date" className="h-9 w-40" value={to} min={from} max={ymd(new Date())} onChange={(e) => setTo(e.target.value)} />
          </label>
          <Button type="submit" size="sm" className="h-9" disabled={!custom || busy}>
            Show
          </Button>
        </form>
      )}
    </div>
  );
}

/** Download rows as a CSV file (Excel-friendly UTF-8). */
export function downloadCsv(rows: (string | number | boolean | null | undefined)[][], name: string) {
  const cell = (v: string | number | boolean | null | undefined) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const blob = new Blob(['﻿' + rows.map((r) => r.map(cell).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

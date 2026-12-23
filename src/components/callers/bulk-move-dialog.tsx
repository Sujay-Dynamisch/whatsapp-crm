'use client';

// Callers → Move leads: pick whose leads, filter them (call status,
// priority, dates, "didn't pick up N+ times", skip paid / closed, limit),
// choose where they go and a few options. A live preview shows exactly how
// many leads move and where before anything changes.
// Server: POST /api/callers/reassign-bulk (src/lib/callers/bulk-move.ts).

import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, ArrowRightLeft, CalendarRange, Check, Filter, Flag, Hash, Loader2, Settings2, Sparkles, Users } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';

export interface BulkCaller {
  id: string;
  name: string;
  leads: number;
  active: boolean;
}

type Status = 'new' | 'called' | 'no_answer';
type ToKind = 'round_robin' | 'caller' | 'chosen' | 'unassigned';

const STATUS_LABEL: Record<Status, string> = { new: 'Not called yet', called: 'Spoke to them', no_answer: "Didn't pick up" };
const UNASSIGNED = 'unassigned';

interface Preview {
  count: number;
  total: number;
  byStatus: Record<string, number>;
  priority: number;
  perTarget: Record<string, number>;
  leads: { id: string; name: string | null; phone: string | null; status: string | null; priority: string | null; from: string; to: string }[];
}

/** yyyy-mm-dd (local) → ISO start of that day / of the next day. */
const dayStart = (d: string) => (d ? new Date(`${d}T00:00:00`).toISOString() : null);
const dayAfter = (d: string) => (d ? new Date(new Date(`${d}T00:00:00`).getTime() + 86_400_000).toISOString() : null);

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-all',
        on
          ? 'border-primary/40 bg-primary/10 text-primary shadow-sm ring-1 ring-primary/20'
          : 'border-border bg-background text-muted-foreground hover:border-foreground/20 hover:text-foreground',
      )}
    >
      {on && <Check className="size-3" />}
      {children}
    </button>
  );
}

function Segmented<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          className={cn(
            'rounded-md px-3 py-1 text-xs font-medium transition-all',
            value === o.value ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Section({ step, icon: Icon, title, hint, children }: { step: number; icon: typeof Users; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-border/70 bg-card/50 p-4">
      <div className="mb-3 flex items-start gap-3">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-primary/20 to-primary/5 text-primary ring-1 ring-primary/20">
          <Icon className="size-3.5" />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-foreground">
            <span className="mr-1.5 text-muted-foreground">{step}.</span>
            {title}
          </p>
          {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
        </div>
      </div>
      <div className="space-y-3">{children}</div>
    </section>
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4 rounded-lg px-1 py-1.5">
      <span className="min-w-0">
        <span className="block text-sm font-medium text-foreground">{label}</span>
        <span className="block text-xs text-muted-foreground">{hint}</span>
      </span>
      <Switch checked={checked} onCheckedChange={(v: boolean) => onChange(v)} />
    </label>
  );
}

export function BulkMoveDialog({ callers, unassigned, onDone }: { callers: BulkCaller[]; unassigned: number; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // 1. Whose leads
  const [from, setFrom] = useState<string[]>([]);
  // 2. Which leads
  const [statuses, setStatuses] = useState<Status[]>([]);
  const [priority, setPriority] = useState<'any' | 'high' | 'normal'>('any');
  const [dateField, setDateField] = useState<'requested' | 'handled'>('requested');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [minNoAnswer, setMinNoAnswer] = useState('');
  const [excludeClosed, setExcludeClosed] = useState(true);
  const [limit, setLimit] = useState('');
  const [order, setOrder] = useState<'oldest' | 'newest'>('oldest');
  // 3. Where
  const [toKind, setToKind] = useState<ToKind>('round_robin');
  const [toCaller, setToCaller] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  // 4. Options
  const [markPriority, setMarkPriority] = useState(false);
  const [resetToNew, setResetToNew] = useState(false);
  const [notify, setNotify] = useState(true);

  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);

  const nameOf = useMemo(() => new Map(callers.map((c) => [c.id, c.name])), [callers]);
  const targets = callers.filter((c) => c.active && !from.includes(c.id));
  const toggle = <T,>(xs: T[], x: T) => (xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x]);

  const to: string | string[] | null =
    toKind === 'round_robin' ? 'round_robin' : toKind === 'unassigned' ? UNASSIGNED : toKind === 'caller' ? toCaller || null : chosen.length ? chosen : null;

  const body = useMemo(
    () => ({
      from,
      to,
      statuses,
      priority,
      dateField,
      dateFrom: dayStart(dateFrom),
      dateTo: dayAfter(dateTo),
      minNoAnswer: statuses.includes('no_answer') ? Number(minNoAnswer) || 0 : 0,
      excludeClosed,
      limit: Number(limit) || 0,
      order,
      markPriority,
      resetToNew,
      notify,
    }),
    [from, to, statuses, priority, dateField, dateFrom, dateTo, minNoAnswer, excludeClosed, limit, order, markPriority, resetToNew, notify],
  );
  const ready = from.length > 0 && to !== null;

  // Live preview (debounced): nothing changes, it only counts.
  useEffect(() => {
    if (!open || !ready) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    let live = true;
    setPreviewing(true);
    const t = setTimeout(async () => {
      try {
        const res = await fetch('/api/callers/reassign-bulk', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...body, preview: true }),
        });
        const d = await res.json().catch(() => ({}));
        if (!live) return;
        if (!res.ok) {
          setPreview(null);
          setPreviewError(d.error || 'Could not count the leads');
        } else {
          setPreview(d as Preview);
          setPreviewError(null);
        }
      } catch {
        if (live) setPreviewError('Could not count the leads');
      } finally {
        if (live) setPreviewing(false);
      }
    }, 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [open, ready, body]);

  const reset = () => {
    setFrom([]);
    setStatuses([]);
    setPriority('any');
    setDateField('requested');
    setDateFrom('');
    setDateTo('');
    setMinNoAnswer('');
    setExcludeClosed(true);
    setLimit('');
    setOrder('oldest');
    setToKind('round_robin');
    setToCaller('');
    setChosen([]);
    setMarkPriority(false);
    setResetToNew(false);
    setNotify(true);
  };

  const move = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/callers/reassign-bulk', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || 'Could not move the leads');
      toast.success(`Moved ${d.moved} lead${d.moved === 1 ? '' : 's'}`);
      setOpen(false);
      reset();
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not move the leads');
    } finally {
      setBusy(false);
    }
  };

  const count = preview?.count ?? 0;
  const targetLabel = (k: string) => (k === UNASSIGNED ? 'Admin Unassigned' : (nameOf.get(k) ?? 'Caller'));

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <ArrowRightLeft className="mr-1.5 h-3.5 w-3.5" />
        Move leads
      </Button>
      <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
        <DialogContent className="gap-0 overflow-hidden p-0 sm:max-w-3xl">
          <DialogHeader className="border-b border-border/70 bg-gradient-to-br from-primary/10 via-background to-background px-6 py-5">
            <div className="flex items-center gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-md shadow-primary/20">
                <ArrowRightLeft className="size-5" />
              </span>
              <div>
                <DialogTitle className="text-lg">Move leads between callers</DialogTitle>
                <DialogDescription>Pick exactly which leads to move — by call status, priority and dates — and where they go.</DialogDescription>
              </div>
            </div>
          </DialogHeader>

          <div className="max-h-[calc(100dvh-16rem)] space-y-4 overflow-y-auto px-6 py-5">
            <Section step={1} icon={Users} title="Whose leads" hint="Choose one or more callers.">
              <div className="flex flex-wrap gap-2">
                {callers.map((c) => (
                  <Chip key={c.id} on={from.includes(c.id)} onClick={() => setFrom(toggle(from, c.id))}>
                    {c.name}
                    <span className="rounded-full bg-muted px-1.5 text-[10px] text-muted-foreground">{c.leads}</span>
                    {!c.active && <span className="text-[10px] text-amber-600">inactive</span>}
                  </Chip>
                ))}
                <Chip on={from.includes(UNASSIGNED)} onClick={() => setFrom(toggle(from, UNASSIGNED))}>
                  Admin Unassigned
                  <span className="rounded-full bg-muted px-1.5 text-[10px] text-muted-foreground">{unassigned}</span>
                </Chip>
              </div>
            </Section>

            <Section step={2} icon={Filter} title="Call status" hint="Pick none to move all their open leads.">
              <div className="flex flex-wrap gap-2">
                {(Object.keys(STATUS_LABEL) as Status[]).map((s) => (
                  <Chip key={s} on={statuses.includes(s)} onClick={() => setStatuses(toggle(statuses, s))}>
                    {STATUS_LABEL[s]}
                  </Chip>
                ))}
                <Chip on={priority === 'high'} onClick={() => setPriority(priority === 'high' ? 'any' : 'high')}>
                  <Flag className="size-3" /> Priority
                </Chip>
              </div>
              {statuses.includes('no_answer') && (
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  Didn&apos;t pick up at least
                  <Input type="number" min={0} max={50} placeholder="1" value={minNoAnswer} onChange={(e) => setMinNoAnswer(e.target.value)} className="h-8 w-16" />
                  times
                </div>
              )}
            </Section>

            <Section step={3} icon={CalendarRange} title="Dates" hint="Optional. Leave empty for any date.">
              <Segmented
                value={dateField}
                onChange={setDateField}
                options={[
                  { value: 'requested', label: 'Lead came in' },
                  { value: 'handled', label: 'Last call marked' },
                ]}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="h-9 w-44" aria-label="From date" />
                <span className="text-xs text-muted-foreground">to</span>
                <Input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="h-9 w-44" aria-label="To date" />
                {(dateFrom || dateTo) && (
                  <button
                    type="button"
                    className="text-xs text-muted-foreground underline-offset-2 hover:underline"
                    onClick={() => {
                      setDateFrom('');
                      setDateTo('');
                    }}
                  >
                    Clear
                  </button>
                )}
              </div>
            </Section>

            <Section step={4} icon={Hash} title="How many" hint="Leave empty to move all of them.">
              <div className="flex flex-wrap items-center gap-2">
                <Input type="number" min={0} max={2000} placeholder="All" value={limit} onChange={(e) => setLimit(e.target.value)} className="h-9 w-28" />
                <Segmented
                  value={order}
                  onChange={setOrder}
                  options={[
                    { value: 'oldest', label: 'Oldest first' },
                    { value: 'newest', label: 'Newest first' },
                  ]}
                />
              </div>
            </Section>

            <Section step={5} icon={Sparkles} title="Move them to">
              <div className="grid gap-2 sm:grid-cols-2">
                {(
                  [
                    ['round_robin', 'Share evenly', 'Across every active caller taking leads'],
                    ['chosen', 'Share among chosen', 'Only the callers you pick, in turn'],
                    ['caller', 'One caller', 'Give all of them to one person'],
                    ['unassigned', 'Admin Unassigned', 'Park them for an admin to hand out'],
                  ] as [ToKind, string, string][]
                ).map(([k, title, hint]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setToKind(k)}
                    className={cn(
                      'rounded-xl border p-3 text-left transition-all',
                      toKind === k ? 'border-primary/50 bg-primary/5 shadow-sm ring-1 ring-primary/20' : 'border-border hover:border-foreground/20',
                    )}
                  >
                    <span className="flex items-center justify-between text-sm font-medium text-foreground">
                      {title}
                      <span className={cn('size-3.5 rounded-full border', toKind === k ? 'border-4 border-primary' : 'border-muted-foreground/40')} />
                    </span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">{hint}</span>
                  </button>
                ))}
              </div>
              {(toKind === 'caller' || toKind === 'chosen') && (
                <div className="flex flex-wrap gap-2">
                  {targets.length === 0 && <p className="text-xs text-muted-foreground">No other active caller.</p>}
                  {targets.map((c) =>
                    toKind === 'caller' ? (
                      <Chip key={c.id} on={toCaller === c.id} onClick={() => setToCaller(c.id)}>
                        {c.name}
                      </Chip>
                    ) : (
                      <Chip key={c.id} on={chosen.includes(c.id)} onClick={() => setChosen(toggle(chosen, c.id))}>
                        {c.name}
                      </Chip>
                    ),
                  )}
                </div>
              )}
            </Section>

            <Section step={6} icon={Settings2} title="Options">
              <div className="divide-y divide-border/60">
                <Toggle label="Skip paid & closed leads" hint="Customers, unsubscribed and closed leads stay where they are." checked={excludeClosed} onChange={setExcludeClosed} />
                <Toggle label="Mark as Priority" hint="They show at the top of the new caller's list." checked={markPriority} onChange={setMarkPriority} />
                <Toggle
                  label="Show as “Not called yet”"
                  hint="A fresh start for the new caller. Call history and caller stats are kept."
                  checked={resetToNew}
                  onChange={setResetToNew}
                />
                <Toggle label="Notify the new owners" hint="One notification per caller, not one per lead." checked={notify} onChange={setNotify} />
              </div>
            </Section>

            {ready && preview && !previewError && (
              <section className="rounded-xl border border-primary/30 bg-primary/5 p-4">
                <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <p className="text-3xl font-bold leading-none text-foreground">{count}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      lead{count === 1 ? '' : 's'} will move
                      {preview.total > count && ` (of ${preview.total} matching)`}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {Object.entries(preview.perTarget).map(([k, n]) => (
                      <span key={k} className="rounded-full bg-background px-2.5 py-1 text-xs font-medium text-foreground ring-1 ring-border">
                        {targetLabel(k)} <span className="text-primary">+{n}</span>
                      </span>
                    ))}
                  </div>
                </div>
                {preview.leads.length > 0 && (
                  <div className="max-h-72 overflow-y-auto rounded-lg border border-border/70 bg-background">
                    <table className="w-full text-xs">
                      <thead className="sticky top-0 bg-muted/80 text-left text-muted-foreground backdrop-blur">
                        <tr>
                          <th className="px-3 py-2 font-medium">Lead</th>
                          <th className="px-3 py-2 font-medium">Status</th>
                          <th className="px-3 py-2 font-medium">Move</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/60">
                        {preview.leads.map((l) => (
                          <tr key={l.id}>
                            <td className="px-3 py-2">
                              <p className="font-medium text-foreground">{l.name || l.phone || 'Unknown'}</p>
                              {l.name && l.phone && <p className="text-muted-foreground">{l.phone}</p>}
                            </td>
                            <td className="px-3 py-2 text-muted-foreground">
                              {l.status ? (STATUS_LABEL[l.status as Status] ?? l.status) : 'Open'}
                              {l.priority === 'high' && <Flag className="ml-1 inline size-3 text-amber-500" />}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                              {targetLabel(l.from)} <ArrowRight className="mx-0.5 inline size-3" /> <span className="font-medium text-foreground">{targetLabel(l.to)}</span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {count > preview.leads.length && (
                      <p className="border-t border-border/60 px-3 py-2 text-center text-xs text-muted-foreground">
                        Showing first {preview.leads.length} of {count}
                      </p>
                    )}
                  </div>
                )}
              </section>
            )}
          </div>

          <div className="flex flex-col gap-3 border-t border-border/70 bg-muted/30 px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 text-xs text-muted-foreground">
              {!ready ? (
                'Choose whose leads and where they go.'
              ) : previewing ? (
                <span className="inline-flex items-center gap-1.5">
                  <Loader2 className="size-3.5 animate-spin" /> Counting…
                </span>
              ) : previewError ? (
                <span className="text-rose-600">{previewError}</span>
              ) : preview ? (
                <div className="space-y-0.5">
                  <p className="text-sm font-semibold text-foreground">
                    {count} lead{count === 1 ? '' : 's'} will move
                  </p>
                  {(Object.keys(preview.byStatus).length > 0 || preview.priority > 0) && (
                    <p>
                      {Object.entries(preview.byStatus)
                        .map(([s, n]) => `${n} ${STATUS_LABEL[s as Status]?.toLowerCase() ?? s}`)
                        .concat(preview.priority ? [`${preview.priority} priority`] : [])
                        .join(' · ')}
                    </p>
                  )}
                </div>
              ) : null}
            </div>
            <div className="flex shrink-0 gap-2">
              <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button disabled={busy || !ready || previewing || !!previewError || count === 0} onClick={() => void move()}>
                {busy && <Loader2 className="mr-1.5 size-4 animate-spin" />}
                Move {count > 0 ? count : ''} lead{count === 1 ? '' : 's'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

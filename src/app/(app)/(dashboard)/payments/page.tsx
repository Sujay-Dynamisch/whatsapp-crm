'use client';

import { PageGuide } from '@/components/guide/page-guide';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { format, formatDistanceToNow } from 'date-fns';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import {
  BadgeCheck,
  Ban,
  CircleDollarSign,
  Clock,
  Copy,
  Loader2,
  MessageCircle,
  PhoneOutgoing,
  RefreshCw,
  Search,
  Send,
  Trash2,
  Undo2,
  UserPlus,
  Wallet,
  X,
  Download,
} from 'lucide-react';
import { PaymentLedgerSheet } from '@/components/payments/payment-ledger-sheet';
import { AddPaymentLead } from '@/components/payments/add-payment-lead';
import { AssignedCaller } from '@/components/contacts/assigned-caller';
import { TrashButton } from '@/components/trash/trash-sheet';

import { useAuth } from '@/hooks/use-auth';
import { Button, buttonVariants } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Hint } from '@/components/ui/hint';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { cn } from '@/lib/utils';
import { useIncrementalList } from '@/hooks/use-incremental-list';
import type { PaymentStatus } from '@/lib/payments/status';
import { SearchNote } from '@/components/search/search-note';
import type { SearchNote as Note } from '@/lib/search/smart';
import { cachedGet } from '@/lib/cache/request-cache';

type Status = PaymentStatus;
type Filter = Status | 'all';

interface Lead {
  contact_id: string;
  status: Status;
  link_sent_at: string | null;
  paid_at: string | null;
  amount: number | null;
  method: string | null;
  note: string | null;
  receipt_at?: string | null;
  receipt_text?: string | null;
  added_at?: string | null;
  caller_id?: string | null;
  caller_name?: string | null;
  contact_name: string | null;
  contact_phone: string | null;
  in_journey: boolean;
  next_message_at: string | null;
  /** Payment ledger (095). */
  total_price?: number | null;
  plan?: 'full' | 'advance' | null;
  received?: number;
  /** In Paid, but only an advance / part payment so far. */
  part_paid?: boolean;
  balance?: number | null;
}

interface Data {
  leads: Lead[];
  /** Lead owners — only for people who see every lead. */
  callers?: { id: string; name: string }[];
  show_callers?: boolean;
  /** Delete, remove card, export, trash: admins, and callers for their own leads. */
  can_manage?: boolean;
  usual_price?: number | null;
  search_note?: Note;
  stats: { pending: number; receipt: number; paid: number; closed: number; paid_today: number; amount_total: number; balance_due?: number; currency: string };
}

const FILTERS: Filter[] = ['pending', 'receipt', 'paid', 'closed', 'all'];
const METHODS = ['upi', 'card', 'netbanking', 'cash', 'other'] as const;

const STATUS_STYLE: Record<Status, string> = {
  pending: 'border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400',
  receipt: 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-400',
  paid: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  closed: 'border-border bg-muted text-muted-foreground',
};

function money(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 0 }).format(amount);
  } catch {
    return `${currency} ${amount}`;
  }
}

export default function PaymentsPage() {
  const t = useTranslations('Payments');
  const { canSendMessages, canManageMembers, hasFeature, can } = useAuth();
  const canAssign = hasFeature('caller_management') && can('callers', 'edit');
  const [data, setData] = useState<Data | null>(null);
  // Draw rows as the user scrolls (the list can hold thousands of leads).
  const { visible: leadRowsVisible, hasMore: leadRowsMore, sentinelRef: leadRowsSentinel } = useIncrementalList(data?.leads ?? [], { step: 40 });
  const [notEnabled, setNotEnabled] = useState(false);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<Filter>('pending');
  const [caller, setCaller] = useState('');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [marking, setMarking] = useState<Lead | null>(null);
  const [adding, setAdding] = useState(false);
  const router = useRouter();
  const [ledgerFor, setLedgerFor] = useState<string | null>(null);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<(typeof METHODS)[number]>('upi');
  const [note, setNote] = useState('');

  useEffect(() => {
    const id = setTimeout(() => setSearch(query.trim()), 300);
    return () => clearTimeout(id);
  }, [query]);

  const load = useCallback(async (cache = false) => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ status: filter, tz: String(new Date().getTimezoneOffset()) });
      if (search) qs.set('q', search);
      if (caller) qs.set('caller', caller);
      const res = await cachedGet(`/api/payments?${qs}`, { freshMs: 20_000, cache, onStale: setData });
      const json = await res.json().catch(() => ({}));
      if (res.status === 404 && json?.error === 'not_enabled') {
        setNotEnabled(true);
        return;
      }
      if (!res.ok) {
        toast.error(json?.error || t('loadFailed'));
        return;
      }
      setData(json);
    } finally {
      setLoading(false);
    }
  }, [filter, search, caller, t]);

  useEffect(() => {
    void load(true);
  }, [load]);

  // Back on this tab (e.g. from the chat): show what changed meanwhile.
  useEffect(() => {
    const onShow = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, [load]);

  async function openChat(lead: Lead) {
    setBusyId(lead.contact_id);
    try {
      const res = await fetch(`/api/payments/${lead.contact_id}/chat`, { method: 'POST' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.conversation_id) {
        toast.error(json?.error || 'Could not open the chat');
        return;
      }
      router.push(`/inbox?c=${json.conversation_id}`);
    } finally {
      setBusyId(null);
    }
  }

  function openMarkPaid(lead: Lead) {
    setMarking(lead);
    setAmount('');
    setMethod('upi');
    setNote('');
  }

  async function confirmPaid() {
    if (!marking) return;
    setBusyId(marking.contact_id);
    try {
      const res = await fetch('/api/payments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contact_id: marking.contact_id, amount: amount || null, method, note }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || t('saveFailed'));
        return;
      }
      toast.success(
        json.journeys_stopped
          ? t('markedPaidStopped', { name: nameOf(marking) })
          : t('markedPaid', { name: nameOf(marking) })
      );
      setMarking(null);
      await load();
    } finally {
      setBusyId(null);
    }
  }

  async function markNotPaid(lead: Lead) {
    if (!(await confirmDialog({ title: t('undoConfirm', { name: nameOf(lead) }), description: t('undoConfirmDesc'), destructive: true, confirmLabel: t('markNotPaid') }))) return;
    setBusyId(lead.contact_id);
    try {
      const res = await fetch(`/api/payments/${lead.contact_id}`, { method: 'DELETE' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || t('saveFailed'));
        return;
      }
      toast.success(t('markedNotPaid', { name: nameOf(lead) }));
      await load();
    } finally {
      setBusyId(null);
    }
  }

  async function removeCard(lead: Lead) {
    if (
      !(await confirmDialog({
        title: `Remove ${nameOf(lead)} from Payments?`,
        description:
          'Their recorded payments move to Trash (you can restore them), and the price, payment record and payment tags are removed. They stop being a customer. The contact, chats and journey are not touched.',
        destructive: true,
        confirmLabel: 'Remove card',
      }))
    )
      return;
    setBusyId(lead.contact_id);
    try {
      const res = await fetch(`/api/payments/${lead.contact_id}/card`, { method: 'DELETE' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || t('saveFailed'));
        return;
      }
      toast.success(`${nameOf(lead)} removed from Payments`);
      await load();
    } finally {
      setBusyId(null);
    }
  }

  async function copy(phone: string) {
    try {
      await navigator.clipboard.writeText(phone);
      toast.success(t('copied'));
    } catch {
      toast.error(phone);
    }
  }

  const nameOf = (l: Lead) => l.contact_name || l.contact_phone || t('unknown');
  const stats = data?.stats;
  const canManage = !!data?.can_manage;
  const conversion = useMemo(() => {
    if (!stats) return null;
    const total = stats.paid + stats.pending + stats.receipt + stats.closed;
    return total ? Math.round((stats.paid / total) * 100) : 0;
  }, [stats]);

  if (notEnabled) {
    return (
      <div className="rounded-2xl border border-dashed border-border p-10 text-center">
        <Wallet className="mx-auto h-8 w-8 text-muted-foreground" />
        <p className="mt-3 font-medium text-foreground">{t('notEnabledTitle')}</p>
        <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">{t('notEnabledHint')}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold text-foreground">{t('title')}</h1>
            <PageGuide module="payments" />
          </div>
          <p className="mt-1 text-sm text-muted-foreground">{t('subtitle')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canSendMessages && (
            <Button size="sm" onClick={() => setAdding(true)}>
              <UserPlus className="h-3.5 w-3.5" />
              Add contact
            </Button>
          )}
          {canManage && (
            <a href="/api/payments/export" download className={buttonVariants({ variant: 'outline', size: 'sm' })}>
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </a>
          )}
          {canManage && <TrashButton kind="payment" canPurge={canManageMembers} onRestored={() => void load()} />}
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
            {t('refresh')}
          </Button>
        </div>
      </div>

      {/* Stats strip */}
      <div className="grid grid-cols-2 overflow-hidden rounded-2xl border border-border bg-card sm:grid-cols-5">
        {[
          { label: t('statPending'), value: stats?.pending, icon: Clock, tone: 'text-amber-500 bg-amber-500/10' },
          { label: t('statPaid'), value: stats?.paid, icon: BadgeCheck, tone: 'text-emerald-500 bg-emerald-500/10', sub: stats ? t('paidToday', { count: stats.paid_today }) : '' },
          { label: t('statCollected'), value: stats ? money(stats.amount_total, stats.currency) : undefined, icon: CircleDollarSign, tone: 'text-primary bg-primary/10' },
          { label: t('statConversion'), value: conversion === null ? undefined : `${conversion}%`, icon: Send, tone: 'text-sky-500 bg-sky-500/10' },
          { label: 'Balance due', value: stats ? money(stats.balance_due ?? 0, stats.currency) : undefined, icon: Wallet, tone: 'text-amber-500 bg-amber-500/10' },
        ].map((s, i) => (
          <div
            key={s.label}
            className={cn(
              'flex items-center gap-3 border-border px-4 py-3',
              // Phones: 2 per row (the 5th spans the row); sm+: 5 in one row.
              i % 2 === 1 && 'border-l',
              i >= 2 && 'border-t sm:border-t-0',
              i > 0 && 'sm:border-l',
              i === 4 && 'col-span-2 sm:col-span-1'
            )}
          >
            <span className={cn('hidden h-9 w-9 shrink-0 items-center justify-center rounded-lg sm:flex', s.tone)}>
              <s.icon className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <p className="truncate text-xl leading-tight font-bold tabular-nums text-foreground">{s.value ?? '—'}</p>
              <p className="truncate text-[11px] text-muted-foreground">
                {s.label}
                {s.sub ? ` · ${s.sub}` : ''}
              </p>
            </div>
          </div>
        ))}
      </div>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('searchPlaceholder')}
            className="h-8 rounded-full pr-8 pl-8 text-sm"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label={t('clearSearch')}
              className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <SearchNote note={search ? data?.search_note : null} className="w-full sm:w-auto" />
        <div className="flex max-w-full gap-0.5 overflow-x-auto rounded-full border border-border bg-muted/40 p-0.5">
          {FILTERS.map((f) => {
            const count = f === 'all' ? undefined : stats?.[f];
            return (
              <button
                key={f}
                type="button"
                onClick={() => setFilter(f)}
                className={cn(
                  'inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors',
                  filter === f ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {loading && filter === f && <Loader2 className="h-3 w-3 animate-spin" />}
                {t(`filter.${f}`)}
                {count !== undefined && <span className={cn('tabular-nums', f === 'receipt' && count > 0 ? 'rounded-full bg-sky-500/15 px-1.5 font-semibold text-sky-700 dark:text-sky-400' : 'text-muted-foreground')}>{count}</span>}
              </button>
            );
          })}
        </div>
        {data?.show_callers && (
          <select
            value={caller}
            onChange={(e) => setCaller(e.target.value)}
            aria-label={t('allCallers')}
            className="h-8 rounded-full border border-border bg-background px-3 text-xs font-medium text-foreground"
          >
            <option value="">{t('allCallers')}</option>
            {(data.callers ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
            <option value="unassigned">{t('unassigned')}</option>
          </select>
        )}
      </div>

      {/* List */}
      {data === null ? (
        <div className="flex h-48 items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      ) : data.leads.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border p-10 text-center">
          <Wallet className="mx-auto h-8 w-8 text-muted-foreground" />
          <p className="mt-3 font-medium text-foreground">{search ? t('noResults') : t(`empty.${filter}`)}</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">{t('emptyHint')}</p>
        </div>
      ) : (
        <ul className={cn('grid gap-3 transition-opacity xl:grid-cols-2', loading && 'pointer-events-none opacity-50')}>
          {leadRowsVisible.map((l) => {
            const name = nameOf(l);
            const busy = busyId === l.contact_id;
            return (
              <li
                key={l.contact_id}
                role="button"
                tabIndex={0}
                onClick={() => setLedgerFor(l.contact_id)}
                onKeyDown={(e) => e.key === 'Enter' && setLedgerFor(l.contact_id)}
                className={cn('cursor-pointer rounded-2xl border border-border bg-card p-4 transition-all hover:border-primary/40 hover:shadow-md', busy && 'opacity-60')}
              >
                <div className="flex items-start gap-3">
                  <div
                    className={cn(
                      'flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-semibold',
                      l.status === 'paid' ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' : 'bg-primary/10 text-primary'
                    )}
                  >
                    {l.status === 'paid' ? <BadgeCheck className="h-5 w-5" /> : name.slice(0, 1).toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate font-semibold text-foreground">{name}</p>
                      <span
                        className={cn(
                          'rounded-full border px-2 py-0.5 text-[11px] font-medium',
                          l.part_paid ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400' : STATUS_STYLE[l.status]
                        )}
                      >
                        {l.part_paid ? 'Part paid' : t(`status.${l.status}`)}
                      </span>
                    </div>
                    {l.contact_phone && (
                      <div className="mt-0.5 flex items-center gap-1.5">
                        <a href={`tel:${l.contact_phone}`} className="text-sm font-medium tabular-nums text-foreground hover:text-primary">
                          {l.contact_phone}
                        </a>
                        <button
                          type="button"
                          onClick={() => void copy(l.contact_phone!)}
                          aria-label={t('copy')}
                          className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                        >
                          <Copy className="h-3 w-3" />
                        </button>
                      </div>
                    )}
                    <div className="mt-2 space-y-1 text-xs text-muted-foreground">
                      {data.show_callers && l.caller_id && <p>{t('callerLine', { name: l.caller_name || t('unassigned') })}</p>}
                      {canAssign && data.show_callers && !l.caller_id && (
                        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-2" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                          <p className="mb-1 font-medium text-amber-700 dark:text-amber-400">No caller yet, so no caller can see this lead.</p>
                          <AssignedCaller contactId={l.contact_id} callerId={null} onChanged={() => void load()} />
                        </div>
                      )}
                      {!l.link_sent_at && !l.receipt_at && l.status === 'pending' && l.added_at && (
                        <p>Added to Payments {formatDistanceToNow(new Date(l.added_at), { addSuffix: true })}</p>
                      )}
                      {l.status === 'receipt' && l.receipt_at && (
                        <div className="text-sky-700 dark:text-sky-400">
                          <p className="font-medium">
                            {t('receiptLine', { when: formatDistanceToNow(new Date(l.receipt_at), { addSuffix: true }) })}
                          </p>
                          {l.receipt_text && <p className="mt-0.5 italic">“{l.receipt_text}”</p>}
                        </div>
                      )}
                      {l.link_sent_at && (
                        <p>
                          {t('linkSent', {
                            when: formatDistanceToNow(new Date(l.link_sent_at), { addSuffix: true }),
                          })}
                        </p>
                      )}
                      {l.status === 'paid' && l.paid_at && (
                        <p className="font-medium text-emerald-600 dark:text-emerald-400">
                          {t('paidLine', {
                            amount:
                              l.amount !== null
                                ? money(Number(l.amount), stats?.currency ?? 'INR')
                                : l.received
                                  ? money(Number(l.received), stats?.currency ?? 'INR')
                                  : t('amountUnknown'),
                            method: l.method ? t(`method.${l.method}`) : '—',
                            when: format(new Date(l.paid_at), 'MMM d, h:mm a'),
                          })}
                        </p>
                      )}
                      {l.status === 'pending' && l.in_journey && (
                        <p className="text-amber-600 dark:text-amber-400">
                          {l.next_message_at
                            ? t('remindersActive', { when: format(new Date(l.next_message_at), 'MMM d, h:mm a') })
                            : t('remindersActiveNoTime')}
                        </p>
                      )}
                      {l.note && <p className="italic">“{l.note}”</p>}
                    </div>
                    {l.total_price ? (
                      <div className="mt-3 rounded-xl bg-muted/50 px-3 py-2">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="text-muted-foreground">
                            {l.plan === 'advance' ? 'Advance' : 'Full'} · {money(Number(l.received ?? 0), stats?.currency ?? 'INR')} of {money(Number(l.total_price), stats?.currency ?? 'INR')}
                          </span>
                          <span className={cn('font-semibold', l.balance ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400')}>
                            {l.balance ? `Balance ${money(Number(l.balance), stats?.currency ?? 'INR')}` : 'Fully paid'}
                          </span>
                        </div>
                        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
                          <div
                            className={cn('h-full rounded-full', l.balance ? 'bg-amber-500' : 'bg-emerald-500')}
                            style={{ width: `${Math.min(100, Math.round((Number(l.received ?? 0) / Number(l.total_price)) * 100))}%` }}
                          />
                        </div>
                      </div>
                    ) : (
                      <p className="mt-2 text-xs text-primary">Tap to add price & payments →</p>
                    )}
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap gap-2" onClick={(e) => e.stopPropagation()}>
                  {canSendMessages && l.status === 'receipt' && (
                    <Button size="sm" onClick={() => setLedgerFor(l.contact_id)}>
                      <Wallet className="h-3.5 w-3.5" />
                      {t('recordReceipt')}
                    </Button>
                  )}
                  {canSendMessages && l.status !== 'paid' && (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            size="sm"
                            variant={l.status === 'receipt' ? 'outline' : 'default'}
                            className={l.status === 'receipt' ? undefined : 'bg-emerald-600 text-white hover:bg-emerald-600/90'}
                            disabled={busy}
                            aria-describedby={`mark-paid-hint-${l.contact_id}`}
                            onClick={() => openMarkPaid(l)}
                          >
                            <BadgeCheck className="h-3.5 w-3.5" />
                            {t('markPaid')}
                          </Button>
                        }
                      />
                      <TooltipContent id={`mark-paid-hint-${l.contact_id}`} className="max-w-xs text-left leading-snug">
                        {t('markPaidHint')}
                      </TooltipContent>
                    </Tooltip>
                  )}
                  {canSendMessages && (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void openChat(l)}>
                      <MessageCircle className="h-3.5 w-3.5" />
                      Open chat
                    </Button>
                  )}
                  {l.contact_phone && (
                    <a href={`tel:${l.contact_phone}`} className={buttonVariants({ size: 'sm', variant: 'outline' })}>
                      <PhoneOutgoing className="h-3.5 w-3.5" />
                      {t('call')}
                    </a>
                  )}
                  {canSendMessages && l.status === 'paid' && !l.part_paid && (
                    <Hint text="Undo Mark fully paid: removes the “paid” tag and payment record, and restarts their payment reminders.">
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => void markNotPaid(l)}>
                        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Undo2 className="h-3.5 w-3.5" />}
                        {t('markNotPaid')}
                      </Button>
                    </Hint>
                  )}
                  {canManage && (
                    <Hint text="Remove this card from Payments. Its payments go to Trash (restorable); the contact, chats and journey stay.">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => void removeCard(l)}
                        className="ml-auto text-muted-foreground hover:bg-rose-500/10 hover:text-rose-600"
                        aria-label={`Remove ${name} from Payments`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </Hint>
                  )}
                  {l.status === 'closed' && (
                    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                      <Ban className="h-3.5 w-3.5" />
                      {t('closedHint')}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
          {leadRowsMore && <li ref={leadRowsSentinel} className="h-8 list-none" aria-hidden />}
        </ul>
      )}

      <PaymentLedgerSheet
        contactId={ledgerFor}
        canEdit={canSendMessages}
        canDelete={canManage}
        onClose={() => setLedgerFor(null)}
        onChanged={() => void load()}
      />

      <AddPaymentLead
        open={adding}
        onOpenChange={setAdding}
        pickCaller={canAssign && !!data?.show_callers}
        usualPrice={data?.usual_price ?? null}
        currency={stats?.currency ?? 'INR'}
        onAdded={(id) => {
          void load();
          setLedgerFor(id);
        }}
      />

      {/* Mark as paid */}
      <Dialog open={!!marking} onOpenChange={(o) => !o && setMarking(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('dialogTitle', { name: marking ? nameOf(marking) : '' })}</DialogTitle>
            <DialogDescription>{t('dialogDesc')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="pay-amount">{t('amount')}</Label>
              <Input
                id="pay-amount"
                type="number"
                min={0}
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder={t('amountPlaceholder')}
              />
            </div>
            <div className="space-y-1.5">
              <Label>{t('methodLabel')}</Label>
              <div className="flex flex-wrap gap-1.5">
                {METHODS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMethod(m)}
                    className={cn(
                      'rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                      method === m ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground hover:text-foreground'
                    )}
                  >
                    {t(`method.${m}`)}
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pay-note">{t('noteLabel')}</Label>
              <Input id="pay-note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder={t('notePlaceholder')} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setMarking(null)}>
              {t('cancel')}
            </Button>
            <Button className="bg-emerald-600 text-white hover:bg-emerald-600/90" onClick={() => void confirmPaid()} disabled={busyId !== null}>
              {busyId ? <Loader2 className="h-4 w-4 animate-spin" /> : <BadgeCheck className="h-4 w-4" />}
              {t('confirmPaid')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

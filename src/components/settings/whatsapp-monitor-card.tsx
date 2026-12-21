'use client';

// Settings → WhatsApp: token expiry and the estimated unpaid Meta balance
// (migration 118). Owners / admins only.

import { useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';

import { META_BILLING_URL } from '@/components/layout/whatsapp-banner';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/hooks/use-auth';
import { formatMoney, useWhatsAppMonitor } from '@/hooks/use-whatsapp-monitor';
import { cn } from '@/lib/utils';

const TONE = { good: 'text-emerald-600 dark:text-emerald-400', warn: 'text-amber-700 dark:text-amber-400', bad: 'text-rose-600 dark:text-rose-400', none: 'text-muted-foreground' };

export function WhatsAppMonitorCard() {
  const t = useTranslations('WhatsAppMonitor');
  const { canManageMembers } = useAuth();
  const { data, act } = useWhatsAppMonitor(canManageMembers);
  const [balance, setBalance] = useState('');
  const [limit, setLimit] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  if (!canManageMembers || !data) return null;

  const { token, bill } = data;
  const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const tokenLine =
    token.state === 'invalid'
      ? { text: t('statusInvalid'), tone: TONE.bad }
      : token.never_expires
        ? { text: t('statusNever'), tone: TONE.good }
        : token.expires_at
          ? { text: t('statusExpires', { date: day(token.expires_at) }), tone: TONE.warn }
          : token.state === 'ok'
            ? { text: t('statusOk'), tone: TONE.good }
            : { text: t('statusUnknown'), tone: TONE.none };
  const limitValue = limit ?? String(bill.limit);

  const run = async (body: { action: string; balance?: string; limit?: string }, done: string) => {
    setBusy(body.action);
    try {
      await act(body);
      toast.success(done);
      setBalance('');
      setLimit(null);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const spinner = (name: string) => busy === name && <Loader2 className="mr-2 size-4 animate-spin" />;

  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle>{t('cardTitle')}</CardTitle>
        <CardDescription>{t('cardDesc')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <section className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-medium">{t('tokenHeading')}</p>
            <p className={cn('text-sm', tokenLine.tone)}>{tokenLine.text}</p>
            {token.checked_at && (
              <p className="text-xs text-muted-foreground">{t('checked', { when: formatDistanceToNow(new Date(token.checked_at), { addSuffix: true }) })}</p>
            )}
          </div>
          <Button variant="outline" size="sm" onClick={() => run({ action: 'check' }, t('checkedNow'))} disabled={busy !== null}>
            {spinner('check')}
            {t('checkNow')}
          </Button>
        </section>

        <section className="space-y-3 border-t pt-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <p className="text-sm font-medium">{t('balanceHeading')}</p>
              {bill.enabled ? (
                <p className={cn('text-sm', bill.level === 'ok' ? TONE.good : bill.level === 'warn' ? TONE.warn : TONE.bad)}>
                  {t('balanceLine', { balance: formatMoney(bill.balance, bill.currency), limit: formatMoney(bill.limit, bill.currency) })}
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">{t('balanceOff')}</p>
              )}
              {bill.enabled && bill.tax > 0 && <p className="text-xs text-muted-foreground">{t('balanceTax', { tax: formatMoney(bill.tax, bill.currency) })}</p>}
              {bill.enabled && bill.checked_at && (
                <p className="text-xs text-muted-foreground">{t('balanceUpdated', { when: formatDistanceToNow(new Date(bill.checked_at), { addSuffix: true }) })}</p>
              )}
              {bill.level === 'declined' && <p className={cn('text-sm', TONE.bad)}>{t('billDeclined')}</p>}
              {bill.enabled && bill.error && <p className="text-xs text-amber-700 dark:text-amber-400">{t('balanceStale')}</p>}
            </div>
            <div className="flex flex-wrap gap-2">
              <a href={META_BILLING_URL} target="_blank" rel="noopener noreferrer" className={cn(buttonVariants({ variant: 'outline', size: 'sm' }))}>
                {t('payInMeta')}
              </a>
              {(bill.enabled || bill.level === 'declined') && (
                <Button
                  size="sm"
                  disabled={busy !== null}
                  onClick={async () => {
                    if (await confirmDialog({ title: t('paidTitle'), description: t('paidDesc'), confirmLabel: t('markPaid') })) await run({ action: 'mark_paid' }, t('paidDone'));
                  }}
                >
                  {spinner('mark_paid')}
                  {t('markPaid')}
                </Button>
              )}
            </div>
          </div>

          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void run({ action: 'set_balance', balance, limit: limitValue }, t('balanceSaved'));
            }}
          >
            <div className="space-y-1">
              <Label htmlFor="wa-balance">{t('balanceInput')}</Label>
              <Input id="wa-balance" type="number" min="0" step="0.01" inputMode="decimal" required value={balance} onChange={(e) => setBalance(e.target.value)} className="w-40" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="wa-limit">{t('limitInput')}</Label>
              <Input id="wa-limit" type="number" min="1" step="0.01" inputMode="decimal" required value={limitValue} onChange={(e) => setLimit(e.target.value)} className="w-40" />
            </div>
            <Button type="submit" variant="outline" disabled={busy !== null}>
              {spinner('set_balance')}
              {t('saveBalance')}
            </Button>
            {bill.enabled && (
              <Button type="button" variant="ghost" disabled={busy !== null} onClick={() => run({ action: 'stop_balance' }, t('balanceStopped'))}>
                {t('stopBalance')}
              </Button>
            )}
          </form>
          <p className="text-xs text-muted-foreground">{t('balanceNote')}</p>
        </section>
      </CardContent>
    </Card>
  );
}

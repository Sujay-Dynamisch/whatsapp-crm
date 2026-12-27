'use client';

// Add a lead to Payments by hand (POST /api/payments/leads): pick an
// existing contact or type a new number, then the price and, if they
// already paid something, the first payment.

import { useEffect, useState } from 'react';
import { Loader2, Search, UserPlus, X } from 'lucide-react';
import { toast } from 'sonner';

import { CallerSelect } from '@/components/contacts/caller-select';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/hooks/use-auth';
import { createClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';
import { SearchNote } from '@/components/search/search-note';
import { applyContactSearch, resolveContactSearch, searchNote, tagEmbed } from '@/lib/search/contacts';
import type { SearchNote as Note } from '@/lib/search/smart';

interface Found {
  id: string;
  name: string | null;
  phone: string | null;
  assigned_caller_id: string | null;
}

const METHODS = [
  ['upi', 'UPI'],
  ['card', 'Card'],
  ['netbanking', 'Net banking'],
  ['cash', 'Cash'],
  ['other', 'Other'],
] as const;
const SELECT =
  'h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50';
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);

export function AddPaymentLead({
  open,
  onOpenChange,
  pickCaller,
  usualPrice,
  currency,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Admins choose the caller; a caller's additions are their own leads. */
  pickCaller: boolean;
  usualPrice: number | null;
  currency: string;
  onAdded: (contactId: string) => void;
}) {
  const { accountId } = useAuth();
  const [isNew, setIsNew] = useState(false);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Found[] | null>(null);
  const [hint, setHint] = useState<Note>(null);
  const [picked, setPicked] = useState<Found | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [caller, setCaller] = useState('');
  const [price, setPrice] = useState('');
  const [plan, setPlan] = useState<'full' | 'advance'>('full');
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('upi');
  const [paidOn, setPaidOn] = useState(today());
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setIsNew(false);
    setQuery('');
    setFound(null);
    setPicked(null);
    setName('');
    setPhone(currency === 'INR' ? '+91 ' : '+');
    setCaller('');
    setPrice(usualPrice ? String(usualPrice) : '');
    setPlan('full');
    setAmount('');
    setMethod('upi');
    setPaidOn(today());
    setNote('');
    // Only when the dialog opens: a background refresh must not clear the form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Search as they type. RLS: callers only find their own leads.
  useEffect(() => {
    const text = query.trim();
    if (!open || isNew || picked || !accountId || text.length < 2) {
      setFound(null);
      return;
    }
    let alive = true;
    const id = setTimeout(async () => {
      const db = createClient();
      const search = await resolveContactSearch(db, accountId, text);
      const { data } = await applyContactSearch(
        db.from('contacts').select(`id, name, phone, assigned_caller_id${tagEmbed(search)}`).eq('account_id', accountId),
        search
      )
        .order('created_at', { ascending: false })
        .limit(8);
      if (!alive) return;
      setFound((data ?? []) as unknown as Found[]);
      setHint(searchNote(search));
    }, 300);
    return () => {
      alive = false;
      clearTimeout(id);
    };
  }, [query, open, isNew, picked, accountId]);

  const needsCaller = pickCaller && (isNew || (!!picked && !picked.assigned_caller_id));
  const ready = (isNew ? phone.replace(/\D/g, '').length >= 8 : !!picked) && Number(price) > 0 && (!needsCaller || !!caller);

  async function save() {
    setSaving(true);
    try {
      const res = await fetch('/api/payments/leads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(isNew ? { name, phone } : { contact_id: picked?.id }),
          caller_id: needsCaller ? caller : undefined,
          total_price: Number(price),
          plan,
          ...(Number(amount) > 0 ? { amount: Number(amount), method, paid_on: paidOn, note } : {}),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || 'Could not add the contact');
      if (json.existing) toast.info('This lead is already in Payments. Nothing was changed: add the payment here.');
      else toast.success(Number(amount) > 0 ? 'Added, and the payment is recorded' : 'Added to Payments');
      onOpenChange(false);
      onAdded(json.contact_id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not add the contact');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !saving && onOpenChange(o)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add a contact to Payments</DialogTitle>
          <DialogDescription>Pick a lead or type a new number, then set the price.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
            {[false, true].map((v) => (
              <button
                key={String(v)}
                type="button"
                aria-pressed={isNew === v}
                onClick={() => {
                  setIsNew(v);
                  setPicked(null);
                }}
                className={cn('rounded-lg px-3 py-1.5 text-sm font-medium', isNew === v ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}
              >
                {v ? 'New contact' : 'Existing lead'}
              </button>
            ))}
          </div>

          {isNew ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="apl-name">Name</Label>
                <Input id="apl-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="apl-phone">WhatsApp number</Label>
                <Input id="apl-phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91 98765 43210" />
              </div>
            </div>
          ) : picked ? (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-primary/40 bg-primary/5 px-3 py-2">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">{picked.name || 'No name'}</p>
                <p className="text-xs tabular-nums text-muted-foreground">{picked.phone}</p>
              </div>
              <Button size="icon" variant="ghost" className="size-8" aria-label="Choose someone else" onClick={() => setPicked(null)}>
                <X className="size-4" />
              </Button>
            </div>
          ) : (
            <div className="space-y-1.5">
              <Label htmlFor="apl-find">Find the lead</Label>
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input id="apl-find" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Name or number" className="pl-8" />
              </div>
              {found && <SearchNote note={hint} />}
              {found && (
                <ul className="max-h-48 overflow-y-auto rounded-xl border border-border">
                  {found.map((c) => (
                    <li key={c.id}>
                      <button type="button" onClick={() => setPicked(c)} className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-muted">
                        <span className="truncate text-foreground">{c.name || 'No name'}</span>
                        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{c.phone}</span>
                      </button>
                    </li>
                  ))}
                  {found.length === 0 && <li className="px-3 py-3 text-xs text-muted-foreground">Nobody found. Choose “New contact” to add them.</li>}
                </ul>
              )}
            </div>
          )}

          {needsCaller && (
            <div className="space-y-1.5">
              <Label htmlFor="apl-caller">Caller</Label>
              <CallerSelect id="apl-caller" value={caller} onChange={setCaller} placeholder="Choose the caller" />
              <p className="text-xs text-muted-foreground">Only this caller and admins will see the lead.</p>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="apl-price">Full price ({currency})</Label>
              <Input id="apl-price" type="number" min="0" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="apl-plan">Payment type</Label>
              <select id="apl-plan" value={plan} onChange={(e) => setPlan(e.target.value as 'full' | 'advance')} className={SELECT}>
                <option value="full">Full payment</option>
                <option value="advance">Advance payment</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="apl-amount">Received so far</Label>
              <Input id="apl-amount" type="number" min="0" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Empty = nothing yet" />
            </div>
            {Number(amount) > 0 && (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="apl-date">Paid on</Label>
                  <Input id="apl-date" type="date" max={today()} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="apl-method">Paid via</Label>
                  <select id="apl-method" value={method} onChange={(e) => setMethod(e.target.value)} className={SELECT}>
                    {METHODS.map(([v, label]) => (
                      <option key={v} value={v}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="apl-note">Note</Label>
                  <Input id="apl-note" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="e.g. transaction ID" />
                </div>
              </>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!ready || saving} onClick={() => void save()}>
            {saving ? <Loader2 className="size-4 animate-spin" /> : <UserPlus className="size-4" />}
            Add
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

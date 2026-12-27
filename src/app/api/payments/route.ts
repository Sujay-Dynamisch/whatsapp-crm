// ============================================================
// GET  /api/payments?status=pending|receipt|paid|closed|all&q=&tz=&caller=   (migration 063)
// POST /api/payments  { contact_id, amount?, method?, note? }
//
// The Payments module for accounts with a payment_tracking row: leads
// who were sent the payment link, who sent a payment receipt nobody has
// recorded yet, who paid and who is not proceeding (status rule:
// src/lib/payments/status.ts). `caller` (a user id or "unassigned") filters
// by lead owner; scoped callers only ever see their own leads.
// POST marks a lead as paid — saves the record, adds the paid tag and
// stops their waiting journey runs that exit on it. Agents and up.
// ============================================================

import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';

import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { UUID_RE } from '@/lib/journeys/api';
import { ensureTag, loadTracking, stopRunsExitingOnTag, tagIdsByName } from '@/lib/payments/tracking';
import { isScopedCaller } from '@/lib/callers/scope';
import { paymentControl } from '@/lib/payments/access';
import { isSuccessfulPaymentReceipt, PAYMENT_SCREENSHOT_TAG } from '@/lib/payments/screenshot';
import { paymentStatus, type PaymentStatus } from '@/lib/payments/status';
import { fetchAll, fetchByIds } from '@/lib/supabase/fetch-all';
import { smartFilter } from '@/lib/search/smart';

const DAY_MS = 864e5;

interface Lead {
  contact_id: string;
  status: PaymentStatus;
  link_sent_at: string | null;
  /** Sent a payment receipt on WhatsApp (payment_screenshot tag). */
  receipt_at: string | null;
  /** Price set (or added by hand) in Payments. */
  added_at: string | null;
  paid_at: string | null;
  amount: number | null;
  method: string | null;
  note: string | null;
}

type PlanRow = { contact_id: string; total_price: number; plan: string; created_at: string };

const sortDate = (l: Lead) => (l.status === 'paid' ? l.paid_at : l.status === 'receipt' ? l.receipt_at : (l.link_sent_at ?? l.receipt_at ?? l.added_at));

/** What the latest receipt says ("₹1,000 paid to … on …"). Only a help for checking: a failure leaves it out. */
async function loadReceiptText(db: SupabaseClient, contactIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  try {
    const convs = await fetchByIds<{ id: string; contact_id: string }>(contactIds, (c) => db.from('conversations').select('id, contact_id').in('contact_id', c));
    const contactOf = new Map(convs.map((c) => [c.id, c.contact_id]));
    const rows = await fetchByIds<{ conversation_id: string; transcript: string; created_at: string }>([...contactOf.keys()], (c) =>
      db
        .from('messages')
        .select('conversation_id, transcript, created_at')
        .in('conversation_id', c)
        .eq('sender_type', 'customer')
        .eq('content_type', 'image')
        .ilike('transcript', 'payment receipt%')
    );
    rows.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
    for (const r of rows) {
      const contactId = contactOf.get(r.conversation_id);
      if (contactId && isSuccessfulPaymentReceipt(r.transcript)) out.set(contactId, r.transcript.replace(/^payment receipt:?\s*/i, '').slice(0, 200));
    }
  } catch (err) {
    console.warn('[payments] receipt text not loaded:', err instanceof Error ? err.message : err);
  }
  return out;
}

export async function GET(request: Request) {
  try {
    const ctx = await getCurrentAccount();
    const { supabase, accountId } = ctx;
    const tracking = await loadTracking(supabase, accountId);
    if (!tracking) return NextResponse.json({ error: 'not_enabled' }, { status: 404 });

    const p = new URL(request.url).searchParams;
    const want = p.get('status') ?? 'pending';
    const search = (p.get('q') ?? '').trim();
    const caller = p.get('caller') ?? '';
    const tz = Math.max(-840, Math.min(840, Number(p.get('tz')) || 0));

    const ids = await tagIdsByName(supabase, accountId, [tracking.pending_tag, tracking.paid_tag, tracking.closed_tag, PAYMENT_SCREENSHOT_TAG]);
    const pendingId = ids.get(tracking.pending_tag.toLowerCase());
    const paidId = ids.get(tracking.paid_tag.toLowerCase());
    const closedId = ids.get(tracking.closed_tag.toLowerCase());
    const receiptId = ids.get(PAYMENT_SCREENSHOT_TAG);
    const tagIds = [pendingId, paidId, closedId, receiptId].filter((x): x is string => !!x);

    // Every row (the API caps one request at 1000 — fetchAll pages).
    const [linkRows, recordRows, installmentRows, planRows] = await Promise.all([
      tagIds.length
        ? fetchAll((from, to) =>
            supabase.from('contact_tags').select('contact_id, tag_id, created_at').in('tag_id', tagIds).order('contact_id').order('tag_id').range(from, to)
          )
        : Promise.resolve([]),
      fetchAll((from, to) =>
        supabase.from('payment_records').select('contact_id, amount, method, note, paid_at').eq('account_id', accountId).order('contact_id').range(from, to)
      ),
      // Ledger payments (095): an advance / part payment counts as paid here too.
      fetchAll((from, to) =>
        supabase.from('payment_installments').select('contact_id, amount, paid_on, created_at').eq('account_id', accountId).order('id').range(from, to)
      ),
      // A price makes a lead part of Payments, link or no link (added by hand).
      fetchAll((from, to) =>
        supabase.from('payment_plans').select('contact_id, total_price, plan, created_at').eq('account_id', accountId).order('contact_id').range(from, to)
      ),
    ]);
    const links = { data: linkRows };
    const records = { data: recordRows };

    const leads = new Map<string, Lead>();
    const lead = (id: string) => {
      let r = leads.get(id);
      if (!r) {
        r = { contact_id: id, status: 'pending', link_sent_at: null, receipt_at: null, added_at: null, paid_at: null, amount: null, method: null, note: null };
        leads.set(id, r);
      }
      return r;
    };
    const paidSet = new Set<string>();
    const closedAt = new Map<string, string>();
    for (const l of (links.data ?? []) as { contact_id: string; tag_id: string; created_at: string }[]) {
      const r = lead(l.contact_id);
      if (l.tag_id === pendingId) r.link_sent_at = l.created_at;
      if (l.tag_id === paidId) {
        paidSet.add(l.contact_id);
        r.paid_at ??= l.created_at;
      }
      if (l.tag_id === closedId) closedAt.set(l.contact_id, l.created_at);
      if (l.tag_id === receiptId) r.receipt_at = l.created_at;
    }
    for (const rec of (records.data ?? []) as { contact_id: string; amount: number | null; method: string | null; note: string | null; paid_at: string }[]) {
      const r = lead(rec.contact_id);
      paidSet.add(rec.contact_id);
      Object.assign(r, { paid_at: rec.paid_at, amount: rec.amount, method: rec.method, note: rec.note });
    }
    for (const x of planRows as PlanRow[]) lead(x.contact_id).added_at = x.created_at;
    // Any money received (advance, part or full) → Paid tab; "Part paid" shows
    // from the balance. The paid TAG still means fully paid (journeys stop on it).
    const fullyPaid = new Set(paidSet); // paid tag / record = fully paid
    const lastPaid = new Map<string, string>();
    const gotSoFar = new Map<string, number>();
    for (const x of installmentRows as { contact_id: string; amount: number; paid_on: string | null; created_at: string }[]) {
      gotSoFar.set(x.contact_id, (gotSoFar.get(x.contact_id) ?? 0) + Number(x.amount));
      const at = x.paid_on ? `${x.paid_on}T12:00:00+05:30` : x.created_at;
      if (!lastPaid.has(x.contact_id) || Date.parse(at) > Date.parse(lastPaid.get(x.contact_id)!)) lastPaid.set(x.contact_id, at);
    }
    for (const [id, got] of gotSoFar) {
      if (got <= 0) continue;
      const r = lead(id);
      paidSet.add(id);
      if (!r.paid_at) r.paid_at = new Date(lastPaid.get(id)!).toISOString();
    }
    for (const [id, r] of leads) {
      r.status = paymentStatus({ paid: paidSet.has(id), receiptAt: r.receipt_at, closedAt: closedAt.get(id) ?? null });
      // Closed leads only matter here if they got the payment link, a price or sent a receipt.
      if (r.status === 'closed' && !r.link_sent_at && !r.receipt_at && !r.added_at) leads.delete(id);
    }

    // Contact details + whether a journey is still sending them messages.
    const contactIds = [...leads.keys()];
    type ContactRow = { id: string; name: string | null; phone: string | null; assigned_caller_id: string | null };
    const receiptIds = contactIds.filter((id) => leads.get(id)!.status === 'receipt');
    const [contactRows, runRows, receiptText, scoped, control] = await Promise.all([
      fetchByIds<ContactRow>(contactIds, (c) =>
        supabase.from('contacts').select('id, name, phone, assigned_caller_id').eq('account_id', accountId).in('id', c)
      ),
      fetchByIds<{ contact_id: string; next_run_at: string | null }>(contactIds, (c) =>
        supabase.from('journey_enrollments').select('contact_id, next_run_at').eq('account_id', accountId).eq('status', 'waiting').in('contact_id', c)
      ),
      loadReceiptText(supabase, receiptIds),
      isScopedCaller(supabase),
      paymentControl(ctx),
    ]);
    const contacts = new Map(contactRows.map((c) => [c.id, c]));
    const running = new Map(runRows.map((e) => [e.contact_id, e.next_run_at]));
    const plans = new Map((planRows as PlanRow[]).map((x) => [x.contact_id, { total: Number(x.total_price), plan: x.plan }]));

    // Lead owners, for people who see more than their own leads.
    const callerName = new Map<string, string>();
    const owners = scoped ? [] : [...new Set(contactRows.map((c) => c.assigned_caller_id).filter((x): x is string => !!x))];
    if (owners.length) {
      const { data: profs } = await supabaseAdmin().from('profiles').select('user_id, full_name, email').eq('account_id', accountId).in('user_id', owners);
      for (const x of (profs ?? []) as { user_id: string; full_name: string | null; email: string | null }[]) {
        callerName.set(x.user_id, x.full_name?.trim() || x.email || 'Unknown');
      }
    }

    const all = [...leads.values()]
      .filter((r) => {
        const c = contacts.get(r.contact_id);
        if (!c) return false;
        if (scoped || !caller) return true;
        return caller === 'unassigned' ? !c.assigned_caller_id : c.assigned_caller_id === caller;
      })
      .map((r) => {
        const plan = plans.get(r.contact_id);
        const got = Math.round((gotSoFar.get(r.contact_id) ?? 0) * 100) / 100;
        return {
          ...r,
          // Paid tab, but only an advance / part so far (no paid tag or record yet).
          part_paid: r.status === 'paid' && !fullyPaid.has(r.contact_id),
          contact_name: contacts.get(r.contact_id)?.name ?? null,
          contact_phone: contacts.get(r.contact_id)?.phone ?? null,
          caller_id: scoped ? null : (contacts.get(r.contact_id)?.assigned_caller_id ?? null),
          caller_name: scoped ? null : (callerName.get(contacts.get(r.contact_id)?.assigned_caller_id ?? '') ?? null),
          receipt_text: receiptText.get(r.contact_id) ?? null,
          in_journey: running.has(r.contact_id),
          next_message_at: running.get(r.contact_id) ?? null,
          total_price: plan?.total ?? null,
          plan: plan?.plan ?? null,
          received: got,
          balance: plan ? Math.max(0, Math.round((plan.total - got) * 100) / 100) : null,
        };
      });

    const local = Date.now() - tz * 60_000;
    const todayStart = local - (((local % DAY_MS) + DAY_MS) % DAY_MS) + tz * 60_000;
    const paid = all.filter((r) => r.status === 'paid');
    const stats = {
      pending: all.filter((r) => r.status === 'pending').length,
      receipt: all.filter((r) => r.status === 'receipt').length,
      paid: paid.length,
      closed: all.filter((r) => r.status === 'closed').length,
      paid_today: paid.filter((r) => r.paid_at && Date.parse(r.paid_at) >= todayStart).length,
      // Money in: every recorded payment (advances too); else the old one-click amount.
      amount_total: all.reduce((s, r) => s + (r.received > 0 ? r.received : r.status === 'paid' ? Number(r.amount) || 0 : 0), 0),
      balance_due: all.reduce((s, r) => s + (r.status !== 'closed' && r.balance ? r.balance : 0), 0),
      currency: tracking.currency,
    };

    const found = smartFilter(
      all.filter((r) => want === 'all' || r.status === want),
      search,
      { text: (r) => [r.contact_name], phone: (r) => r.contact_phone }
    );
    const list = found.rows
      .sort((a, b) => {
        const ta = Date.parse(sortDate(a) ?? '') || 0;
        const tb = Date.parse(sortDate(b) ?? '') || 0;
        return tb - ta;
      })
      .slice(0, 5000);

    const callers = [...callerName].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
    // The usual price, to prefill "Add contact".
    const prices = new Map<number, number>();
    for (const x of plans.values()) prices.set(x.total, (prices.get(x.total) ?? 0) + 1);
    const usual = [...prices].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    return NextResponse.json({ leads: list, search_note: found.note, stats, callers, show_callers: !scoped, can_manage: !!control, usual_price: usual });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent');
    const tracking = await loadTracking(supabase, accountId);
    if (!tracking) return NextResponse.json({ error: 'not_enabled' }, { status: 404 });

    const body = (await request.json().catch(() => ({}))) as {
      contact_id?: string;
      amount?: number | string | null;
      method?: string | null;
      note?: string | null;
    };
    if (!body.contact_id || !UUID_RE.test(body.contact_id)) {
      return NextResponse.json({ error: 'contact_id is required' }, { status: 400 });
    }
    const amount = body.amount === null || body.amount === undefined || body.amount === '' ? null : Number(body.amount);
    if (amount !== null && (!Number.isFinite(amount) || amount < 0)) {
      return NextResponse.json({ error: 'Amount must be a positive number' }, { status: 400 });
    }

    const db = supabaseAdmin();
    // RLS client: a scoped caller (086) can only mark their own leads.
    const { data: contact } = await supabase
      .from('contacts')
      .select('id')
      .eq('id', body.contact_id)
      .eq('account_id', accountId)
      .maybeSingle();
    if (!contact) return NextResponse.json({ error: 'Contact not found' }, { status: 404 });

    const now = new Date();
    const { error } = await db.from('payment_records').upsert(
      {
        account_id: accountId,
        contact_id: body.contact_id,
        amount,
        method: body.method?.toString().slice(0, 40) || null,
        note: body.note?.toString().slice(0, 500) || null,
        paid_at: now.toISOString(),
        marked_by: userId,
      },
      { onConflict: 'contact_id' }
    );
    if (error) throw error;

    const paidTagId = await ensureTag(db, accountId, userId, tracking.paid_tag);
    await db
      .from('contact_tags')
      .upsert({ contact_id: body.contact_id, tag_id: paidTagId }, { onConflict: 'contact_id,tag_id', ignoreDuplicates: true });

    const { data: profile } = await supabase.from('profiles').select('full_name').eq('user_id', userId).maybeSingle();
    const who = (profile?.full_name as string | null)?.trim() || 'a team member';
    const stopped = await stopRunsExitingOnTag(db, {
      accountId,
      contactId: body.contact_id,
      tagId: paidTagId,
      reason: `Marked as paid by ${who}`,
      now,
      completed: true,
    });
    return NextResponse.json({ paid: true, journeys_stopped: stopped });
  } catch (error) {
    return toErrorResponse(error);
  }
}

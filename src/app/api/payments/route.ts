// ============================================================
// GET  /api/payments?status=pending|paid|closed|all&q=&tz=   (migration 063)
// POST /api/payments  { contact_id, amount?, method?, note? }
//
// The Payments module for accounts with a payment_tracking row: leads
// who were sent the payment link, who paid and who is not proceeding.
// POST marks a lead as paid — saves the record, adds the paid tag and
// stops their waiting journey runs that exit on it. Agents and up.
// ============================================================

import { NextResponse } from 'next/server';

import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { UUID_RE } from '@/lib/journeys/api';
import { ensureTag, loadTracking, stopRunsExitingOnTag, tagIdsByName } from '@/lib/payments/tracking';
import { fetchAll } from '@/lib/supabase/fetch-all';

type Status = 'pending' | 'paid' | 'closed';
const DAY_MS = 864e5;

interface Lead {
  contact_id: string;
  status: Status;
  link_sent_at: string | null;
  paid_at: string | null;
  amount: number | null;
  method: string | null;
  note: string | null;
}

export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await getCurrentAccount();
    const tracking = await loadTracking(supabase, accountId);
    if (!tracking) return NextResponse.json({ error: 'not_enabled' }, { status: 404 });

    const p = new URL(request.url).searchParams;
    const want = p.get('status') ?? 'pending';
    const search = (p.get('q') ?? '').trim().toLowerCase();
    const tz = Math.max(-840, Math.min(840, Number(p.get('tz')) || 0));

    const ids = await tagIdsByName(supabase, accountId, [tracking.pending_tag, tracking.paid_tag, tracking.closed_tag]);
    const pendingId = ids.get(tracking.pending_tag.toLowerCase());
    const paidId = ids.get(tracking.paid_tag.toLowerCase());
    const closedId = ids.get(tracking.closed_tag.toLowerCase());
    const tagIds = [pendingId, paidId, closedId].filter((x): x is string => !!x);

    // Every row (the API caps one request at 1000 — fetchAll pages).
    const [linkRows, recordRows, installmentRows] = await Promise.all([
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
    ]);
    const links = { data: linkRows };
    const records = { data: recordRows };

    const leads = new Map<string, Lead>();
    const lead = (id: string) => {
      let r = leads.get(id);
      if (!r) {
        r = { contact_id: id, status: 'pending', link_sent_at: null, paid_at: null, amount: null, method: null, note: null };
        leads.set(id, r);
      }
      return r;
    };
    const paidSet = new Set<string>();
    const closedSet = new Set<string>();
    for (const l of (links.data ?? []) as { contact_id: string; tag_id: string; created_at: string }[]) {
      const r = lead(l.contact_id);
      if (l.tag_id === pendingId) r.link_sent_at = l.created_at;
      if (l.tag_id === paidId) {
        paidSet.add(l.contact_id);
        r.paid_at ??= l.created_at;
      }
      if (l.tag_id === closedId) closedSet.add(l.contact_id);
    }
    for (const rec of (records.data ?? []) as { contact_id: string; amount: number | null; method: string | null; note: string | null; paid_at: string }[]) {
      const r = lead(rec.contact_id);
      paidSet.add(rec.contact_id);
      Object.assign(r, { paid_at: rec.paid_at, amount: rec.amount, method: rec.method, note: rec.note });
    }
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
      r.status = paidSet.has(id) ? 'paid' : closedSet.has(id) ? 'closed' : 'pending';
      // Closed leads only matter here if they were sent the payment link.
      if (r.status === 'closed' && !r.link_sent_at) leads.delete(id);
    }

    // Contact details + whether a journey is still sending them messages.
    const contactIds = [...leads.keys()];
    const contacts = new Map<string, { name: string | null; phone: string | null }>();
    const running = new Map<string, string | null>();
    for (let i = 0; i < contactIds.length; i += 500) {
      const chunk = contactIds.slice(i, i + 500);
      const [cs, runs] = await Promise.all([
        supabase.from('contacts').select('id, name, phone').eq('account_id', accountId).in('id', chunk),
        supabase
          .from('journey_enrollments')
          .select('contact_id, next_run_at')
          .eq('account_id', accountId)
          .eq('status', 'waiting')
          .in('contact_id', chunk),
      ]);
      for (const c of (cs.data ?? []) as { id: string; name: string | null; phone: string | null }[]) contacts.set(c.id, c);
      for (const e of (runs.data ?? []) as { contact_id: string; next_run_at: string | null }[]) running.set(e.contact_id, e.next_run_at);
    }

    // Payment ledger (095): price, type, amount received, balance.
    const plans = new Map<string, { total: number; plan: string }>();
    const received = new Map<string, number>();
    for (let i = 0; i < contactIds.length; i += 500) {
      const chunk = contactIds.slice(i, i + 500);
      const [pl, inst] = await Promise.all([
        supabase.from('payment_plans').select('contact_id, total_price, plan').in('contact_id', chunk),
        supabase.from('payment_installments').select('contact_id, amount').in('contact_id', chunk),
      ]);
      for (const p of (pl.data ?? []) as { contact_id: string; total_price: number; plan: string }[]) plans.set(p.contact_id, { total: Number(p.total_price), plan: p.plan });
      for (const x of (inst.data ?? []) as { contact_id: string; amount: number }[]) received.set(x.contact_id, (received.get(x.contact_id) ?? 0) + Number(x.amount));
    }

    const all = [...leads.values()]
      .filter((r) => contacts.has(r.contact_id))
      .map((r) => {
        const plan = plans.get(r.contact_id);
        const got = Math.round((received.get(r.contact_id) ?? 0) * 100) / 100;
        return {
          ...r,
          // Paid tab, but only an advance / part so far (no paid tag or record yet).
          part_paid: r.status === 'paid' && !fullyPaid.has(r.contact_id),
          contact_name: contacts.get(r.contact_id)?.name ?? null,
          contact_phone: contacts.get(r.contact_id)?.phone ?? null,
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
      paid: paid.length,
      closed: all.filter((r) => r.status === 'closed').length,
      paid_today: paid.filter((r) => r.paid_at && Date.parse(r.paid_at) >= todayStart).length,
      // Money in: every recorded payment (advances too); else the old one-click amount.
      amount_total: all.reduce((s, r) => s + (r.received > 0 ? r.received : r.status === 'paid' ? Number(r.amount) || 0 : 0), 0),
      balance_due: all.reduce((s, r) => s + (r.status !== 'closed' && r.balance ? r.balance : 0), 0),
      currency: tracking.currency,
    };

    const list = all
      .filter((r) => want === 'all' || r.status === want)
      .filter(
        (r) =>
          !search ||
          (r.contact_name ?? '').toLowerCase().includes(search) ||
          (r.contact_phone ?? '').toLowerCase().includes(search)
      )
      .sort((a, b) => {
        const ta = Date.parse((a.status === 'paid' ? a.paid_at : a.link_sent_at) ?? '') || 0;
        const tb = Date.parse((b.status === 'paid' ? b.paid_at : b.link_sent_at) ?? '') || 0;
        return tb - ta;
      })
      .slice(0, 500);

    return NextResponse.json({ leads: list, stats });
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

// ============================================================
// POST /api/payments/leads — add a lead to Payments by hand
//   { contact_id } or { name?, phone }        who
//   { caller_id? }                            admins: who owns the lead
//   { total_price, plan: 'full'|'advance' }   price
//   { amount?, method?, paid_on?, note? }     first payment, if any
//
// A lead without a caller is invisible to every caller, so a caller's own
// additions become their leads and admins choose one. A lead that already
// has a caller keeps them; a lead already priced in Payments is returned
// untouched ({ existing: true }).
// ============================================================

import { NextResponse } from 'next/server';

import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { isScopedCaller } from '@/lib/callers/scope';
import { reassignContact, requireCallersAccess } from '@/lib/callers/server';
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { UUID_RE } from '@/lib/journeys/api';
import { reconcileLedger } from '@/lib/payments/ledger';
import { parsePayment } from '@/lib/payments/ledger-api';
import { loadTracking } from '@/lib/payments/tracking';
import { parseInternationalPhone } from '@/lib/whatsapp/phone-utils';

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent');
    const tracking = await loadTracking(supabase, accountId);
    if (!tracking) return bad('not_enabled', 404);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

    // Check everything before writing anything.
    const total = Number(body.total_price);
    if (!Number.isFinite(total) || total <= 0) return bad('Enter the full price');
    const plan = body.plan === 'advance' ? 'advance' : 'full';
    const hasPayment = body.amount !== undefined && body.amount !== null && body.amount !== '';
    const payment = hasPayment ? parsePayment(body) : null;
    if (payment && 'error' in payment) return bad(payment.error as string);

    const db = supabaseAdmin();
    const scoped = await isScopedCaller(supabase);
    let caller: string | null = scoped ? userId : null;
    if (!scoped && body.caller_id) {
      await requireCallersAccess('edit');
      if (!UUID_RE.test(String(body.caller_id))) return bad('Pick an active caller');
      const { data } = await db.from('callers').select('status').eq('account_id', accountId).eq('user_id', body.caller_id).maybeSingle();
      if (data?.status !== 'active') return bad('Pick an active caller');
      caller = String(body.caller_id);
    }

    type Found = { id: string; assigned_caller_id: string | null };
    let contact: Found | null = null;
    let created = false;
    if (body.contact_id) {
      if (!UUID_RE.test(String(body.contact_id))) return bad('Invalid contact');
      // RLS client: a scoped caller (086) only finds their own leads.
      const { data } = await supabase.from('contacts').select('id, assigned_caller_id').eq('id', body.contact_id).eq('account_id', accountId).maybeSingle();
      if (!data) return bad('Contact not found', 404);
      contact = data as Found;
    } else {
      const phone = parseInternationalPhone(String(body.phone ?? ''));
      if (!phone) return bad('Enter the WhatsApp number with + and country code, e.g. +91 98765 43210');
      contact = (await findExistingContact(db, accountId, phone)) as unknown as Found | null;
      if (!contact) {
        const { data, error } = await db
          .from('contacts')
          .insert({ account_id: accountId, user_id: userId, name: String(body.name ?? '').trim().slice(0, 120) || null, phone })
          .select('id, assigned_caller_id')
          .single();
        if (error && isUniqueViolation(error)) contact = (await findExistingContact(db, accountId, phone)) as unknown as Found | null;
        else if (error) throw error;
        else created = true;
        contact ??= data as Found | null;
      }
      if (!contact) throw new Error('Could not add the contact');
      if (scoped && !created && contact.assigned_caller_id && contact.assigned_caller_id !== userId) {
        const { data: visible } = await supabase.from('contacts').select('id').eq('id', contact.id).maybeSingle();
        if (!visible) return bad("This number is another caller's lead. Ask an admin to move it to you.", 409);
      }
    }

    // Unowned: give it an owner (audited; the new caller is notified).
    if (caller && !contact.assigned_caller_id) {
      await reassignContact(db, { accountId, contactId: contact.id, toCallerId: caller, actorId: userId, reason: 'ADDED_IN_PAYMENTS', notify: caller !== userId });
    }

    const { data: priced } = await db.from('payment_plans').select('contact_id').eq('account_id', accountId).eq('contact_id', contact.id).maybeSingle();
    if (priced) return NextResponse.json({ contact_id: contact.id, existing: true });

    const { error: planError } = await db.from('payment_plans').insert({
      contact_id: contact.id,
      account_id: accountId,
      total_price: Math.round(total * 100) / 100,
      plan,
      updated_by: userId,
    });
    // Someone priced them at the same moment: leave theirs.
    if (planError && isUniqueViolation(planError)) return NextResponse.json({ contact_id: contact.id, existing: true });
    if (planError) throw planError;
    if (payment) {
      const { error } = await db.from('payment_installments').insert({
        ...payment.value,
        account_id: accountId,
        contact_id: contact.id,
        created_by: userId,
        updated_by: userId,
      });
      if (error) throw error;
    }
    const { data: profile } = await supabase.from('profiles').select('full_name').eq('user_id', userId).maybeSingle();
    await reconcileLedger(db, { accountId, contactId: contact.id, userId, who: (profile?.full_name as string | null)?.trim() || 'a team member', tracking });
    return NextResponse.json({ contact_id: contact.id, existing: false, created });
  } catch (error) {
    return toErrorResponse(error);
  }
}

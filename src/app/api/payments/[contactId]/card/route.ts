// ============================================================
// DELETE /api/payments/[contactId]/card   — admins, and callers for their own leads
// Removes a lead's card from the Payments page: every ledger payment goes
// to the trash (restorable from Payments → Trash), and the payment record,
// price/plan and the payment tags (link sent / paid / closed / receipt) are removed.
// The contact, chats, journeys and callbacks stay. With no payment left the
// lead stops being a customer (migration 122).
// ============================================================

import { NextResponse } from 'next/server';

import { toErrorResponse } from '@/lib/auth/account';
import { paymentControl } from '@/lib/payments/access';
import { guard } from '@/lib/payments/ledger-api';
import { PAYMENT_SCREENSHOT_TAG } from '@/lib/payments/screenshot';
import { tagIdsByName } from '@/lib/payments/tracking';
import { trashPayment } from '@/lib/trash/server';

export async function DELETE(_request: Request, { params }: { params: Promise<{ contactId: string }> }) {
  try {
    const { contactId } = await params;
    const g = await guard(contactId, true);
    if ('error' in g) return g.error;
    if (!(await paymentControl(g.ctx))) return NextResponse.json({ error: 'You cannot remove payment cards' }, { status: 403 });
    const { db, tracking } = g;
    const { accountId, userId } = g.ctx;

    const { data: installments, error } = await db
      .from('payment_installments')
      .select('id')
      .eq('account_id', accountId)
      .eq('contact_id', contactId);
    if (error) throw error;
    for (const p of installments ?? []) await trashPayment(db, { accountId, userId, contactId, id: p.id as string });

    await db.from('payment_records').delete().eq('account_id', accountId).eq('contact_id', contactId);
    await db.from('payment_plans').delete().eq('account_id', accountId).eq('contact_id', contactId);
    const tags = await tagIdsByName(db, accountId, [tracking.pending_tag, tracking.paid_tag, tracking.closed_tag, PAYMENT_SCREENSHOT_TAG]);
    const tagIds = [...tags.values()];
    if (tagIds.length) await db.from('contact_tags').delete().eq('contact_id', contactId).in('tag_id', tagIds);

    return NextResponse.json({ removed: true, payments_trashed: installments?.length ?? 0 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

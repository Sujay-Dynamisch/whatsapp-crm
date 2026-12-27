// ============================================================
// /api/trash/[id]   (migration 100)
//   POST    restore the item exactly as it was (admins; callers: a
//           payment of their own lead)
//   DELETE  delete it forever (admins only)
// ============================================================

import { NextResponse } from 'next/server';

import { ForbiddenError, getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account';
import { hasMinRole } from '@/lib/auth/roles';
import { visibleContactIds } from '@/lib/callers/scope';
import { paymentControl } from '@/lib/payments/access';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { UUID_RE } from '@/lib/journeys/api';
import { TrashError, purgeTrash, restoreTrash } from '@/lib/trash/server';

type Params = { params: Promise<{ id: string }> };

function handle(err: unknown) {
  if (err instanceof TrashError) return NextResponse.json({ error: err.message }, { status: err.status });
  return toErrorResponse(err);
}

export async function POST(_request: Request, { params }: Params) {
  try {
    const ctx = await getCurrentAccount();
    const { supabase, accountId, userId } = ctx;
    const { id } = await params;
    if (!UUID_RE.test(id)) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
    if (!hasMinRole(ctx.role, 'admin')) {
      if (!(await paymentControl(ctx))) throw new ForbiddenError();
      const { data: item } = await supabaseAdmin().from('trash_items').select('kind, contact_id').eq('id', id).eq('account_id', accountId).maybeSingle();
      const contactId = item?.kind === 'payment' ? (item.contact_id as string | null) : null;
      if (!contactId || !(await visibleContactIds(supabase, [contactId])).has(contactId)) throw new TrashError('This item is no longer in the trash', 404);
    }
    const { data: profile } = await supabase.from('profiles').select('full_name').eq('user_id', userId).maybeSingle();
    const who = (profile?.full_name as string | null)?.trim() || 'an admin';
    const r = await restoreTrash(supabaseAdmin(), { accountId, userId, trashId: id, who });
    return NextResponse.json({ ok: true, kind: r.kind });
  } catch (error) {
    return handle(error);
  }
}

export async function DELETE(_request: Request, { params }: Params) {
  try {
    const { accountId } = await requireRole('admin');
    const { id } = await params;
    if (!UUID_RE.test(id)) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
    await purgeTrash(supabaseAdmin(), { accountId, trashId: id });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handle(error);
  }
}

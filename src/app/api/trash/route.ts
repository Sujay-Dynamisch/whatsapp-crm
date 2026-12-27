// ============================================================
// GET /api/trash?kind=callback|payment   (migration 100)
// Deleted callback requests / payment entries. Admins; callers see the
// payment entries of their own leads.
// ============================================================

import { NextResponse } from 'next/server';

import { ForbiddenError, getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { hasMinRole } from '@/lib/auth/roles';
import { visibleContactIds } from '@/lib/callers/scope';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { paymentControl } from '@/lib/payments/access';
import { listTrash } from '@/lib/trash/server';

export async function GET(request: Request) {
  try {
    const ctx = await getCurrentAccount();
    const kind = new URL(request.url).searchParams.get('kind');
    if (kind !== 'callback' && kind !== 'payment') return NextResponse.json({ error: 'Invalid kind' }, { status: 400 });
    if (hasMinRole(ctx.role, 'admin')) return NextResponse.json({ items: await listTrash(supabaseAdmin(), ctx.accountId, kind) });
    if (kind !== 'payment' || !(await paymentControl(ctx))) throw new ForbiddenError();
    const items = await listTrash(supabaseAdmin(), ctx.accountId, kind, 1000);
    const mine = await visibleContactIds(ctx.supabase, items.map((i) => (i as { contact_id?: string | null }).contact_id));
    return NextResponse.json({ items: items.filter((i) => mine.has((i as { contact_id?: string | null }).contact_id ?? '')) });
  } catch (error) {
    return toErrorResponse(error);
  }
}

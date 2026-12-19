import { NextResponse } from 'next/server';

import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { optOutContact } from '@/lib/contacts/opt-out-intent';
import { ContactTagWriteError } from '@/lib/contacts/tag-write';
import { removeOptOutReviewTag, removeUnsubscribeTag } from '@/lib/contacts/unsubscribe';
import { supabaseAdmin } from '@/lib/flows/admin-client';

/**
 * POST { action } — a caller or admin decides a lead's opt-out by hand.
 *   opt_out      → unsubscribe tag, running journey ends now
 *   keep         → not an opt-out: clears the "check opt-out" mark
 *   resubscribe  → removes the unsubscribe tag
 *
 * Service role because callers can't write journey runs; the tag helpers
 * check that the contact belongs to the caller's own account first.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { accountId, userId } = await requireRole('agent');
    const { id: contactId } = await params;
    const { action } = ((await request.json().catch(() => null)) ?? {}) as { action?: unknown };
    const db = supabaseAdmin();

    if (action === 'opt_out') await optOutContact(db, { accountId, contactId, ownerUserId: userId });
    else if (action === 'keep') await removeOptOutReviewTag(db, accountId, contactId);
    else if (action === 'resubscribe') await removeUnsubscribeTag(db, accountId, contactId);
    else return NextResponse.json({ error: 'Invalid action' }, { status: 400 });

    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof ContactTagWriteError) return NextResponse.json({ error: error.message }, { status: error.status });
    return toErrorResponse(error);
  }
}

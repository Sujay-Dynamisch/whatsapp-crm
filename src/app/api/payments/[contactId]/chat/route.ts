// POST /api/payments/[contactId]/chat — the lead's inbox chat (created when
// they have none yet, e.g. a contact added by hand). Sends nothing.

import { NextResponse } from 'next/server';

import { toErrorResponse } from '@/lib/auth/account';
import { ensureConversation } from '@/lib/journeys/engine';
import { guard } from '@/lib/payments/ledger-api';

export async function POST(_request: Request, { params }: { params: Promise<{ contactId: string }> }) {
  try {
    const { contactId } = await params;
    const g = await guard(contactId, true);
    if ('error' in g) return g.error;
    return NextResponse.json({ conversation_id: await ensureConversation(g.db, g.ctx.accountId, contactId, g.ctx.userId) });
  } catch (error) {
    return toErrorResponse(error);
  }
}

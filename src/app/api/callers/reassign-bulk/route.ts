// ============================================================
// POST /api/callers/reassign-bulk
//   { from: '<callerId>' | 'unassigned' | [..], to: '<callerId>' | 'round_robin' | 'unassigned' | ['<callerId>', ..],
//     statuses?, priority?, dateField?, dateFrom?, dateTo?, minNoAnswer?, excludeClosed?, limit?, order?,
//     markPriority?, resetToNew?, notify?, preview? }
//
// Move leads between callers, optionally filtered (src/lib/callers/bulk-move.ts).
// `preview: true` only counts what would move — nothing changes.
// Each move is audited like a manual reassignment; each receiving caller
// gets ONE summary notification. The rotation for new leads is not touched.
// ============================================================

import { NextResponse } from 'next/server';

import { toErrorResponse } from '@/lib/auth/account';
import { MoveInputError, parseMoveRequest, previewMove, runMove } from '@/lib/callers/bulk-move';
import { requireCallersAccess } from '@/lib/callers/server';

// Up to 2,000 leads, one audited move each.
export const maxDuration = 300;

export async function POST(request: Request) {
  try {
    const { admin, accountId, userId } = await requireCallersAccess('edit');
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    try {
      const req = parseMoveRequest(body);
      if (body.preview === true) return NextResponse.json(await previewMove(admin, accountId, req));
      return NextResponse.json(await runMove(admin, accountId, userId, req));
    } catch (e) {
      if (e instanceof MoveInputError) return NextResponse.json({ error: e.message }, { status: 400 });
      throw e;
    }
  } catch (error) {
    return toErrorResponse(error);
  }
}

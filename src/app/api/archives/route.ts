// ============================================================
// /api/archives   Lead archive (migration 116)
//   GET  — the account's archive files (members) + what the user may do
//   POST — { action: 'preview' | 'run' }   (admins / owners)
//          preview: how many finished leads / messages would be archived
//          run:     write the compressed CSV, then delete those messages
// ============================================================

import { NextResponse } from 'next/server';

import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account';
import { hasMinRole } from '@/lib/auth/roles';
import { isScopedCaller } from '@/lib/callers/scope';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { previewArchive, runArchive } from '@/lib/archive/leads';

export const maxDuration = 300;

export async function GET() {
  try {
    const { supabase, role } = await getCurrentAccount();
    const { data, error } = await supabase
      .from('lead_archives')
      .select('id, created_at, bytes, leads, messages, idle_days')
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw error;
    const scoped = await isScopedCaller(supabase);
    return NextResponse.json({ archives: data ?? [], canRun: hasMinRole(role, 'admin'), canDownload: !scoped });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin');
    const body = (await request.json().catch(() => ({}))) as { action?: string };
    const db = supabaseAdmin();
    if (body.action === 'preview') return NextResponse.json(await previewArchive(db, accountId));
    if (body.action === 'run') return NextResponse.json(await runArchive(db, { accountId, userId }));
    return NextResponse.json({ error: "action must be 'preview' or 'run'" }, { status: 400 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

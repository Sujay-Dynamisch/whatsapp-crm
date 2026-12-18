// ============================================================
// GET /api/archives/[id]/download   (migration 116)
// A 5-minute signed link to one archive file. Members of the account
// only, and not scoped callers (the file holds every archived lead, not
// just their own customers).
// ============================================================

import { NextResponse } from 'next/server';

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { isScopedCaller } from '@/lib/callers/scope';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { UUID_RE } from '@/lib/journeys/api';
import { ARCHIVE_BUCKET } from '@/lib/archive/leads';

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { supabase, accountId } = await getCurrentAccount();
    const { id } = await params;
    if (!UUID_RE.test(id)) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
    if (await isScopedCaller(supabase)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
    // RLS: only this account's archives are visible.
    const { data: row } = await supabase.from('lead_archives').select('file_path, account_id').eq('id', id).maybeSingle();
    if (!row || row.account_id !== accountId) return NextResponse.json({ error: 'Archive not found' }, { status: 404 });
    const { data, error } = await supabaseAdmin().storage.from(ARCHIVE_BUCKET).createSignedUrl(String(row.file_path), 300, { download: true });
    if (error || !data?.signedUrl) return NextResponse.json({ error: 'Could not create the download link' }, { status: 502 });
    return NextResponse.json({ url: data.signedUrl });
  } catch (error) {
    return toErrorResponse(error);
  }
}

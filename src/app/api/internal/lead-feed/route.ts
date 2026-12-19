// ============================================================
// POST /api/internal/lead-feed  { account_id, page }
// journeyTick's second way to the website when it can't connect directly
// (see lib/lead-sync/source.ts). Server to server only: needs the shared
// scheduler secret, and reads nothing but the account's own saved source.
// ============================================================

import { timingSafeEqual } from 'crypto';
import { NextResponse } from 'next/server';

import { SCHEDULER_SECRET_HEADER } from '@/lib/broadcast-scheduling/config';
import { MAX_PAGES, readSourcePage, sourceErrorText } from '@/lib/lead-sync/source';
import { getSupabaseAdmin } from '@/lib/supabase/admin';

export const maxDuration = 30;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function POST(request: Request) {
  const expected = process.env.BROADCAST_SCHEDULER_SECRET?.trim();
  if (!expected) return reply({ error: 'not configured' }, 503);
  const got = Buffer.from(request.headers.get(SCHEDULER_SECRET_HEADER) ?? '');
  const want = Buffer.from(expected);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return reply({ error: 'Unauthorized' }, 401);

  const body = (await request.json().catch(() => null)) as { account_id?: unknown; page?: unknown } | null;
  const accountId = body?.account_id;
  const page = body?.page;
  if (typeof accountId !== 'string' || !UUID.test(accountId) || !Number.isInteger(page) || (page as number) < 1 || (page as number) > MAX_PAGES) {
    return reply({ error: 'account_id and page are required' }, 400);
  }

  const { data: source, error } = await getSupabaseAdmin()
    .from('lead_sync_sources')
    .select('source_url')
    .eq('account_id', accountId)
    .eq('enabled', true)
    .maybeSingle();
  if (error) return reply({ error: 'could not read the source' }, 500);
  if (!source) return reply({ error: 'no enabled source' }, 404);

  try {
    return reply(await readSourcePage(source.source_url as string, page as number));
  } catch (err) {
    return reply({ error: sourceErrorText(err) }, 502);
  }
}

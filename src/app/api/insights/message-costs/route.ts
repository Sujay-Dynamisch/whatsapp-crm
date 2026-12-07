// ============================================================
// GET /api/insights/message-costs?from=<ISO>&to=<ISO>&tz=<offset>
// What WhatsApp (Meta) charged for this account's messages in [from, to):
// totals, per category and per day — read live from Meta's pricing
// analytics, so it matches WhatsApp Manager. Owners, admins and staff;
// callers (scoped to their own leads) are refused. The access token is
// read server-side only and never sent to the browser.
// ============================================================

import { NextResponse } from 'next/server';

import { supabaseAdmin } from '@/lib/automations/admin-client';
import { ForbiddenError, getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { hasMinRole } from '@/lib/auth/roles';
import { isScopedCaller } from '@/lib/callers/scope';
import { decrypt } from '@/lib/whatsapp/encryption';
import { fetchPricingAnalytics, fetchWabaCurrency, summarizePricing } from '@/lib/whatsapp/pricing-analytics';

const DAY_MS = 864e5;

export async function GET(request: Request) {
  try {
    const { supabase, accountId, role } = await getCurrentAccount();
    if (!hasMinRole(role, 'agent') || (await isScopedCaller(supabase))) throw new ForbiddenError('Only the owner, admins and staff can see message costs');

    const p = new URL(request.url).searchParams;
    const from = new Date(p.get('from') ?? '');
    const to = new Date(p.get('to') ?? '');
    const tz = Math.max(-840, Math.min(840, Number(p.get('tz')) || 0));
    if (isNaN(from.getTime()) || isNaN(to.getTime()) || from >= to || to.getTime() - from.getTime() > 400 * DAY_MS) {
      return NextResponse.json({ error: 'Pick a valid date range (up to 1 year)' }, { status: 400 });
    }

    const admin = supabaseAdmin();
    const { data: cfg } = await admin.from('whatsapp_config').select('waba_id, access_token').eq('account_id', accountId).maybeSingle();
    if (!cfg?.waba_id || !cfg.access_token) {
      return NextResponse.json({ error: 'Connect WhatsApp first (Settings → WhatsApp).' }, { status: 409 });
    }

    const end = Math.min(to.getTime(), Date.now());
    let points;
    let currency: string;
    try {
      const token = decrypt(cfg.access_token as string);
      [points, currency] = await Promise.all([
        fetchPricingAnalytics(cfg.waba_id as string, token, Math.floor(from.getTime() / 1000), Math.ceil(end / 1000)),
        fetchWabaCurrency(cfg.waba_id as string, token),
      ]);
    } catch (err) {
      console.error('[message-costs] Meta pricing analytics failed:', err instanceof Error ? err.message : err);
      return NextResponse.json({ error: 'WhatsApp did not return the cost report right now. Try again in a minute.' }, { status: 502 });
    }
    return NextResponse.json({
      from: from.toISOString(),
      to: to.toISOString(),
      currency,
      ...summarizePricing(points, tz),
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}

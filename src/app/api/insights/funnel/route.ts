// ============================================================
// GET /api/insights/funnel?from=<ISO>&to=<ISO>[&leads=1]
// The lead funnel for website registrations in [from, to): registered →
// confirmation → replied / tapped → payment link → paid. `leads=1` adds
// one row per lead (for the CSV export). Owners, admins and staff;
// callers (scoped to their own leads) are refused.
// ============================================================

import { NextResponse } from 'next/server';

import { ForbiddenError, getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { hasMinRole } from '@/lib/auth/roles';
import { isScopedCaller } from '@/lib/callers/scope';
import { CONFIRMATION_TEMPLATE, REGISTRATION_TAGS, computeFunnel, normalizeButton } from '@/lib/insights/funnel';
import { fetchAll } from '@/lib/supabase/fetch-all';

const DAY_MS = 864e5;
const CHUNK = 300;

function chunks<T>(xs: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += CHUNK) out.push(xs.slice(i, i + CHUNK));
  return out;
}

export async function GET(request: Request) {
  try {
    const { supabase, accountId, role } = await getCurrentAccount();
    if (!hasMinRole(role, 'agent') || (await isScopedCaller(supabase))) throw new ForbiddenError('Only the owner, admins and staff can see the funnel');

    const p = new URL(request.url).searchParams;
    const from = new Date(p.get('from') ?? '');
    const to = new Date(p.get('to') ?? '');
    if (isNaN(from.getTime()) || isNaN(to.getTime()) || from >= to || to.getTime() - from.getTime() > 400 * DAY_MS) {
      return NextResponse.json({ error: 'Pick a valid date range (up to 1 year)' }, { status: 400 });
    }

    // 1. Leads added in the range that carry a registration tag.
    const added = await fetchAll<{ id: string; name: string | null; phone: string | null; created_at: string }>((lo, hi) =>
      supabase
        .from('contacts')
        .select('id, name, phone, created_at')
        .eq('account_id', accountId)
        .gte('created_at', from.toISOString())
        .lt('created_at', to.toISOString())
        .order('id')
        .range(lo, hi)
    );
    const tags = new Map<string, Set<string>>();
    for (const part of chunks(added.map((c) => c.id))) {
      const { data, error } = await supabase.from('contact_tags').select('contact_id, tags(name)').in('contact_id', part);
      if (error) throw error;
      for (const r of data ?? []) {
        const t = (Array.isArray(r.tags) ? r.tags[0] : r.tags) as { name?: string } | null;
        if (!t?.name) continue;
        const set = tags.get(r.contact_id as string) ?? new Set<string>();
        set.add(t.name.toLowerCase());
        tags.set(r.contact_id as string, set);
      }
    }
    const cohortRows = added.filter((c) => REGISTRATION_TAGS.some((t) => tags.get(c.id)?.has(t)));
    const cohort = cohortRows.map((c) => c.id);

    // 2. Per-lead facts, in chunks.
    const confirmations: { contact_id: string; status: string | null }[] = [];
    const replied = new Set<string>();
    const clicks: { contact_id: string; button: string }[] = [];
    const converted = new Set<string>();
    for (const part of chunks(cohort)) {
      const [conf, conv, taps, paid] = await Promise.all([
        supabase.from('journey_messages').select('contact_id, status').eq('account_id', accountId).eq('template_name', CONFIRMATION_TEMPLATE).in('contact_id', part),
        supabase.from('conversations').select('contact_id').not('last_customer_message_at', 'is', null).in('contact_id', part),
        supabase.from('button_clicks').select('contact_id, button_text, button_payload').eq('account_id', accountId).in('contact_id', part),
        supabase.from('conversions').select('contact_id').eq('account_id', accountId).in('contact_id', part),
      ]);
      for (const res of [conf, conv, taps, paid]) if (res.error) throw res.error;
      confirmations.push(...((conf.data ?? []) as { contact_id: string; status: string | null }[]));
      for (const r of conv.data ?? []) replied.add(r.contact_id as string);
      for (const r of taps.data ?? []) clicks.push({ contact_id: r.contact_id as string, button: (r.button_text || r.button_payload || '') as string });
      for (const r of paid.data ?? []) converted.add(r.contact_id as string);
    }
    // A tap is a reply too (stored as a customer message).
    for (const c of clicks) replied.add(c.contact_id);

    const funnel = computeFunnel({ cohort, confirmations, replied, clicks, tags, converted });

    let leads: unknown[] | undefined;
    if (p.get('leads') === '1') {
      // Best status per lead: read > delivered > sent (failed sends ignored).
      const RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3 };
      const confirmed = new Map<string, string>();
      for (const c of confirmations) {
        const st = c.status === 'read' || c.status === 'delivered' ? c.status : c.status === 'failed' ? null : 'sent';
        if (st && (RANK[st] ?? 0) > (RANK[confirmed.get(c.contact_id) ?? ''] ?? 0)) confirmed.set(c.contact_id, st);
      }
      const tapsBy = new Map<string, Set<string>>();
      for (const c of clicks) {
        const set = tapsBy.get(c.contact_id) ?? new Set<string>();
        set.add(normalizeButton(c.button));
        tapsBy.set(c.contact_id, set);
      }
      const has = (id: string, t: string) => tags.get(id)?.has(t) ?? false;
      leads = cohortRows
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .map((c) => ({
          name: c.name,
          phone: c.phone,
          registered_at: c.created_at,
          confirmation: confirmed.get(c.id) ?? 'not sent',
          replied: replied.has(c.id),
          buttons: [...(tapsBy.get(c.id) ?? [])].join(' | '),
          payment_link_sent: has(c.id, 'payment_link_sent'),
          payment_screenshot: has(c.id, 'payment_screenshot'),
          paid: converted.has(c.id) || has(c.id, 'paid') || has(c.id, 'customer'),
        }));
    }

    return NextResponse.json({ from: from.toISOString(), to: to.toISOString(), funnel, ...(leads ? { leads } : {}) });
  } catch (error) {
    return toErrorResponse(error);
  }
}

// ============================================================
// GET /api/button-clicks?days=30[&broadcast_id=…]   (migration 046)
//     ?days=custom&from=<ISO>&to=<ISO>  — any range (max 366 days)
//     &tz=<Date#getTimezoneOffset>     — local days for the daily log
//
// Summary + recent taps for the Button Clicks tab. Any account member
// may read. Gated by the 'button_analytics' feature (middleware path
// rule + a restrictive RLS policy on button_clicks).
// ============================================================

import { NextResponse } from 'next/server';

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';

const RANGES = [7, 30, 90, 365];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RECENT_LIMIT = 500;
const DAILY_LIMIT = 20000;
const DAY_MS = 864e5;

/** Local YYYY-MM-DD of an instant for a viewer `offsetMin` (getTimezoneOffset) from UTC. */
function localDay(iso: string, offsetMin: number): string {
  return new Date(Date.parse(iso) - offsetMin * 60_000).toISOString().slice(0, 10);
}

export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await getCurrentAccount();
    const url = new URL(request.url);

    const rawDays = url.searchParams.get('days');
    const broadcastId = url.searchParams.get('broadcast_id');
    if (broadcastId && !UUID_RE.test(broadcastId)) {
      return NextResponse.json({ error: 'Invalid broadcast_id' }, { status: 400 });
    }

    const tz = Math.max(-840, Math.min(840, Number(url.searchParams.get('tz')) || 0));
    let to = new Date();
    let from: Date;
    let days: number | 'today' | 'custom';

    if (rawDays === 'custom') {
      const f = new Date(url.searchParams.get('from') ?? '');
      const t = new Date(url.searchParams.get('to') ?? '');
      if (isNaN(f.getTime()) || isNaN(t.getTime()) || f >= t || t.getTime() - f.getTime() > 366 * DAY_MS) {
        return NextResponse.json({ error: 'Pick a valid date range (up to 1 year)' }, { status: 400 });
      }
      days = 'custom';
      from = f;
      to = t;
    } else if (rawDays === 'today' || rawDays === '0') {
      days = rawDays === '0' ? 0 : 'today';
      const fromParam = url.searchParams.get('from');
      if (fromParam && !isNaN(new Date(fromParam).getTime())) {
        from = new Date(fromParam);
      } else {
        from = new Date(to);
        from.setHours(0, 0, 0, 0);
      }
    } else {
      const daysParam = Number(rawDays ?? 30);
      days = RANGES.includes(daysParam) ? daysParam : 30;
      from = new Date(to.getTime() - days * 24 * 60 * 60 * 1000);
    }

    const { data: summary, error: summaryErr } = await supabase.rpc('button_click_summary', {
      p_from: from.toISOString(),
      p_to: to.toISOString(),
    });
    if (summaryErr) {
      console.error('[button-clicks] summary failed:', summaryErr.message);
      return NextResponse.json({ error: 'Failed to load button clicks' }, { status: 500 });
    }

    let recentQuery = supabase
      .from('button_clicks')
      .select(
        'id, clicked_at, button_text, button_payload, button_kind, card_index, source, template_name, broadcast_id, conversation_id, contact:contacts(id, name, phone), broadcast:broadcasts(id, name)'
      )
      .eq('account_id', accountId)
      .gte('clicked_at', from.toISOString())
      .lt('clicked_at', to.toISOString())
      .order('clicked_at', { ascending: false })
      .limit(RECENT_LIMIT);
    if (broadcastId) recentQuery = recentQuery.eq('broadcast_id', broadcastId);

    const { data: recent, error: recentErr } = await recentQuery;
    if (recentErr) {
      console.error('[button-clicks] recent failed:', recentErr.message);
      return NextResponse.json({ error: 'Failed to load button clicks' }, { status: 500 });
    }

    // Daily log: taps and people per local day and button.
    let dailyQuery = supabase
      .from('button_clicks')
      .select('clicked_at, button_text, button_payload, contact_id')
      .eq('account_id', accountId)
      .gte('clicked_at', from.toISOString())
      .lt('clicked_at', to.toISOString())
      .order('clicked_at', { ascending: false })
      .limit(DAILY_LIMIT);
    if (broadcastId) dailyQuery = dailyQuery.eq('broadcast_id', broadcastId);
    const { data: dailyRows, error: dailyErr } = await dailyQuery;
    if (dailyErr) {
      console.error('[button-clicks] daily failed:', dailyErr.message);
      return NextResponse.json({ error: 'Failed to load button clicks' }, { status: 500 });
    }
    const cells = new Map<string, { date: string; button: string; clicks: number; people: Set<string> }>();
    for (const r of dailyRows ?? []) {
      const date = localDay(r.clicked_at as string, tz);
      // Same words, different apostrophes (’ vs ') → one button.
      const button = String(r.button_text || r.button_payload || '—').replace(/[’‘]/g, "'").trim();
      const key = `${date}|${button.toLowerCase()}`;
      const cell = cells.get(key) ?? { date, button, clicks: 0, people: new Set<string>() };
      cell.clicks++;
      if (r.contact_id) cell.people.add(r.contact_id as string);
      cells.set(key, cell);
    }
    const daily = [...cells.values()]
      .map((c) => ({ date: c.date, button: c.button, clicks: c.clicks, people: c.people.size }))
      .sort((a, b) => b.date.localeCompare(a.date) || b.clicks - a.clicks);

    return NextResponse.json({
      days,
      from: from.toISOString(),
      to: to.toISOString(),
      summary,
      recent: recent ?? [],
      daily,
      dailyTruncated: (dailyRows ?? []).length >= DAILY_LIMIT,
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}

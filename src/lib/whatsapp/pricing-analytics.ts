// ============================================================
// WhatsApp message costs from Meta (GET /{waba-id}?fields=pricing_analytics).
// The same numbers as WhatsApp Manager → Insights → Pricing: messages
// Meta charged for, per day and category, in the WABA's currency.
//
//   fetchPricingAnalytics  — calls Meta (daily buckets, all pages; long
//                            ranges split into ≤ 90-day requests)
//   summarizePricing       — pure: totals, per category, per day
// ============================================================

import { META_API_BASE } from '@/lib/whatsapp/meta-api';

export interface PricingPoint {
  start: number; // unix seconds (bucket start)
  end: number;
  pricing_category?: string; // MARKETING | UTILITY | AUTHENTICATION | SERVICE | …
  pricing_type?: string; // REGULAR | FREE_CUSTOMER_SERVICE | FREE_ENTRY_POINT
  volume?: number;
  cost?: number;
}

const WINDOW_S = 90 * 86400;

async function graphGet(url: string, token: string): Promise<Record<string, unknown>> {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: { message?: string } };
  if (!res.ok) throw new Error(body.error?.message ?? `Meta API ${res.status}`);
  return body;
}

/** Cost points (daily buckets by default) for [startSec, endSec) (all pages). */
export async function fetchPricingAnalytics(wabaId: string, token: string, startSec: number, endSec: number, granularity: 'DAILY' | 'HALF_HOUR' = 'DAILY'): Promise<PricingPoint[]> {
  const out: PricingPoint[] = [];
  for (let s = startSec; s < endSec; s += WINDOW_S) {
    const e = Math.min(endSec, s + WINDOW_S);
    const fields = `pricing_analytics.start(${s}).end(${e}).granularity(${granularity}).dimensions(["PRICING_CATEGORY","PRICING_TYPE"])`;
    const body = await graphGet(`${META_API_BASE}/${wabaId}?fields=${encodeURIComponent(fields)}`, token);
    let page = body.pricing_analytics as { data?: { data_points?: PricingPoint[] }[]; paging?: { next?: string } } | undefined;
    for (let guard = 0; page && guard < 50; guard++) {
      for (const d of page.data ?? []) out.push(...(d.data_points ?? []));
      if (!page.paging?.next) break;
      page = (await graphGet(page.paging.next, token)) as typeof page;
    }
  }
  return out;
}

/** The WABA's billing currency (e.g. INR). */
export async function fetchWabaCurrency(wabaId: string, token: string): Promise<string> {
  const body = await graphGet(`${META_API_BASE}/${wabaId}?fields=currency`, token);
  return typeof body.currency === 'string' ? body.currency : 'USD';
}

export const COST_CATEGORIES = ['MARKETING', 'UTILITY', 'AUTHENTICATION', 'SERVICE'] as const;
export type CostCategory = (typeof COST_CATEGORIES)[number] | 'OTHER';

function category(c: string | undefined): CostCategory {
  const k = String(c ?? '').toUpperCase();
  if (k.startsWith('MARKETING')) return 'MARKETING'; // incl. MARKETING_LITE
  if (k.startsWith('AUTHENTICATION')) return 'AUTHENTICATION'; // incl. _INTERNATIONAL
  if (k === 'UTILITY' || k === 'SERVICE') return k;
  return 'OTHER';
}

export interface CostCell {
  messages: number;
  cost: number;
  /** Messages Meta did not charge for (free service / free entry point). */
  free: number;
}

export interface PricingSummary {
  total: CostCell;
  byCategory: Record<CostCategory, CostCell>;
  /** One row per day (local date), newest first. */
  daily: { date: string; total: CostCell; byCategory: Record<CostCategory, CostCell> }[];
}

const empty = (): CostCell => ({ messages: 0, cost: 0, free: 0 });
const emptyCats = (): Record<CostCategory, CostCell> => ({
  MARKETING: empty(),
  UTILITY: empty(),
  AUTHENTICATION: empty(),
  SERVICE: empty(),
  OTHER: empty(),
});
const round = (n: number) => Math.round(n * 100) / 100;

function add(cell: CostCell, p: PricingPoint) {
  const v = Number(p.volume) || 0;
  const c = Number(p.cost) || 0;
  cell.messages += v;
  cell.cost += c;
  if (String(p.pricing_type ?? '').startsWith('FREE') || c === 0) cell.free += v;
}

/** `offsetMin` = the viewer's Date#getTimezoneOffset (IST = -330). */
export function summarizePricing(points: PricingPoint[], offsetMin: number): PricingSummary {
  const total = empty();
  const byCategory = emptyCats();
  const days = new Map<string, { date: string; total: CostCell; byCategory: Record<CostCategory, CostCell> }>();
  for (const p of points) {
    // Meta's daily bucket starts at the WABA's midnight; +1h keeps it on
    // the right local date when the viewer's zone differs a little.
    const date = new Date((p.start + 3600) * 1000 - offsetMin * 60_000).toISOString().slice(0, 10);
    const day = days.get(date) ?? { date, total: empty(), byCategory: emptyCats() };
    const cat = category(p.pricing_category);
    for (const cell of [total, byCategory[cat], day.total, day.byCategory[cat]]) add(cell, p);
    days.set(date, day);
  }
  const fix = (c: CostCell) => ((c.cost = round(c.cost)), c);
  fix(total);
  Object.values(byCategory).forEach(fix);
  const daily = [...days.values()].sort((a, b) => b.date.localeCompare(a.date));
  for (const d of daily) {
    fix(d.total);
    Object.values(d.byCategory).forEach(fix);
  }
  return { total, byCategory, daily };
}

// ============================================================
// WhatsApp monitor (migration 118): warns owners/admins before — or as
// soon as — WhatsApp stops sending.
//
//   token    Meta's debug_token says whether the saved access token still
//            works and when it expires. Alerts: 7 / 3 / 1 days before, the
//            moment it stops working, and when it works again.
//   balance  Meta has no API for the unpaid balance, so it is estimated:
//            what an admin entered (0 after "Mark as paid") + the charges
//            Meta reports since then. Alerts at 80% and 100% of the limit.
//            Meta's reports lag and exclude tax, so a real decline (error
//            131042) always raises the alert, whatever the estimate says.
//
// Run by journeyTick, and by GET /api/whatsapp/monitor when the last check
// is old (so it still works while the scheduler is down).
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import { notifyAccountAdmins } from '@/lib/health/health';
import { decrypt } from '@/lib/whatsapp/encryption';
import { META_API_BASE } from '@/lib/whatsapp/meta-api';
import { fetchPricingAnalytics, fetchWabaCurrency } from '@/lib/whatsapp/pricing-analytics';

export const TOKEN_CHECK_MS = 5 * 60_000;
export const BILL_CHECK_MS = 30 * 60_000;
export const EXPIRY_WARN_DAYS = 7;
export const BILL_WARN_RATIO = 0.8;
/** Meta: "Business eligibility payment issue". */
export const PAYMENT_ERROR_CODE = 131042;
const DAY_MS = 864e5;

export type TokenState = 'unknown' | 'ok' | 'expiring' | 'invalid';
export type BillLevel = 'off' | 'ok' | 'warn' | 'limit' | 'declined';

export interface MonitorRow {
  account_id: string;
  token_state: TokenState;
  token_never_expires: boolean;
  token_expires_at: string | null;
  token_error: string | null;
  token_checked_at: string | null;
  token_notified: string;
  bill_enabled: boolean;
  bill_limit: number;
  bill_base: number;
  bill_since: string | null;
  bill_spent: number;
  bill_currency: string | null;
  bill_declined_at: string | null;
  bill_error: string | null;
  bill_checked_at: string | null;
  bill_notified: string;
}

interface WaConfig {
  account_id: string;
  phone_number_id: string | null;
  waba_id: string | null;
  access_token: string | null;
  app_id: string | null;
  app_secret: string | null;
}

export interface TokenInfo {
  valid: boolean;
  /** null = never expires, or Meta didn't say (see `never`). */
  expiresAt: Date | null;
  never: boolean;
  error: string | null;
}

interface GraphError {
  message?: string;
  code?: number;
}

async function graph(url: string, token?: string): Promise<{ ok: boolean; status: number; body: { error?: GraphError; data?: Record<string, unknown> } }> {
  const res = await fetch(url, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  });
  return { ok: res.ok, status: res.status, body: await res.json().catch(() => ({})) };
}

/**
 * Is this token usable, and until when? Throws when Meta gave no clear
 * answer (network, 5xx, wrong app secret…) — that must never be read as
 * "expired".
 */
export async function inspectToken(args: { token: string; phoneNumberId: string; appId?: string | null; appSecret?: string | null }): Promise<TokenInfo> {
  if (args.appId && args.appSecret) {
    const r = await graph(
      `${META_API_BASE}/debug_token?input_token=${encodeURIComponent(args.token)}&access_token=${encodeURIComponent(`${args.appId}|${args.appSecret}`)}`,
    );
    const d = r.ok ? (r.body.data as { is_valid?: boolean; expires_at?: number; error?: GraphError } | undefined) : undefined;
    if (d?.is_valid === false) return { valid: false, expiresAt: null, never: false, error: d.error?.message ?? 'The access token is no longer valid.' };
    if (d?.is_valid === true) {
      const exp = Number(d.expires_at);
      return { valid: true, expiresAt: exp > 0 ? new Date(exp * 1000) : null, never: d.expires_at === 0, error: null };
    }
    // Not a clear answer (e.g. the app secret was changed) → ask with the token itself.
  }
  const r = await graph(`${META_API_BASE}/${encodeURIComponent(args.phoneNumberId)}?fields=id`, args.token);
  if (r.ok) return { valid: true, expiresAt: null, never: false, error: null };
  if (r.body.error?.code === 190) return { valid: false, expiresAt: null, never: false, error: r.body.error.message ?? 'The access token is no longer valid.' };
  throw new Error(`token check: ${r.body.error?.message ?? `HTTP ${r.status}`}`);
}

export function tokenStateOf(t: TokenInfo, now: Date): TokenState {
  if (!t.valid) return 'invalid';
  if (!t.expiresAt) return 'ok';
  const left = t.expiresAt.getTime() - now.getTime();
  return left <= 0 ? 'invalid' : left <= EXPIRY_WARN_DAYS * DAY_MS ? 'expiring' : 'ok';
}

/** Which alert this state deserves ('' = none). Each key is sent once. */
export function tokenAlertKey(state: TokenState, expiresAt: string | null, now: Date): string {
  if (state === 'invalid') return 'invalid';
  if (state !== 'expiring' || !expiresAt) return '';
  const days = (Date.parse(expiresAt) - now.getTime()) / DAY_MS;
  return days <= 1 ? 'expiring:1' : days <= 3 ? 'expiring:3' : `expiring:${EXPIRY_WARN_DAYS}`;
}

/** Tax Meta adds on top of the balance (India: 18% GST), shown as an estimate the way Meta shows it. */
export const BILL_TAX_RATE: Record<string, number> = { INR: 0.18 };
export function taxOf(balance: number, currency: string | null): number {
  return Math.round(balance * (BILL_TAX_RATE[currency || 'INR'] ?? 0) * 100) / 100;
}

export function balanceOf(m: Pick<MonitorRow, 'bill_base' | 'bill_spent'>): number {
  return Math.round((Number(m.bill_base) + Number(m.bill_spent)) * 100) / 100;
}

export function billLevel(m: Pick<MonitorRow, 'bill_enabled' | 'bill_base' | 'bill_spent' | 'bill_limit' | 'bill_declined_at'>): BillLevel {
  if (m.bill_declined_at) return 'declined';
  if (!m.bill_enabled) return 'off';
  const balance = balanceOf(m);
  const limit = Number(m.bill_limit);
  return balance >= limit ? 'limit' : balance >= limit * BILL_WARN_RATIO ? 'warn' : 'ok';
}

export function money(amount: number, currency: string | null): string {
  const n = Math.round(amount).toLocaleString('en-IN');
  return !currency || currency === 'INR' ? `₹${n}` : `${currency} ${n}`;
}

async function loadRow(db: SupabaseClient, accountId: string): Promise<MonitorRow> {
  const read = async () => {
    const { data, error } = await db.from('whatsapp_monitor').select('*').eq('account_id', accountId).maybeSingle();
    if (error) throw new Error(`whatsapp_monitor: ${error.message}`);
    return data as MonitorRow | null;
  };
  const row = await read();
  if (row) return row;
  await db.from('whatsapp_monitor').upsert({ account_id: accountId }, { onConflict: 'account_id', ignoreDuplicates: true });
  const created = await read();
  if (!created) throw new Error('whatsapp_monitor: row missing');
  return created;
}

async function save(db: SupabaseClient, accountId: string, patch: Partial<MonitorRow>, now: Date): Promise<void> {
  const { error } = await db.from('whatsapp_monitor').update({ ...patch, updated_at: now.toISOString() }).eq('account_id', accountId);
  if (error) throw new Error(`whatsapp_monitor: ${error.message}`);
}

/** Set the "last alert" marker; true for the one caller that changed it (parallel checks alert once). */
async function claim(db: SupabaseClient, accountId: string, column: 'token_notified' | 'bill_notified', key: string): Promise<boolean> {
  const { data, error } = await db.from('whatsapp_monitor').update({ [column]: key }).eq('account_id', accountId).neq(column, key).select('account_id');
  if (error) throw new Error(`whatsapp_monitor: ${error.message}`);
  return (data ?? []).length > 0;
}

const CONFIG_COLS = 'account_id, phone_number_id, waba_id, access_token, app_id, app_secret';

async function loadConfig(db: SupabaseClient, accountId: string): Promise<WaConfig | null> {
  const { data } = await db.from('whatsapp_config').select(CONFIG_COLS).eq('account_id', accountId).maybeSingle();
  return (data as WaConfig | null) ?? null;
}

const dateIst = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });

/** Check the saved token with Meta, store the result, alert on a change. */
export async function checkToken(db: SupabaseClient, accountId: string, now = new Date()): Promise<MonitorRow | null> {
  const cfg = await loadConfig(db, accountId);
  if (!cfg?.access_token || !cfg.phone_number_id) return null;
  const before = await loadRow(db, accountId);
  const info = await inspectToken({
    token: decrypt(cfg.access_token),
    phoneNumberId: cfg.phone_number_id,
    appId: cfg.app_id,
    appSecret: cfg.app_secret ? decrypt(cfg.app_secret) : null,
  });
  // A new token was saved while Meta answered about the old one → drop the old answer.
  if ((await loadConfig(db, accountId))?.access_token !== cfg.access_token) return before;

  const state = tokenStateOf(info, now);
  const patch = {
    token_state: state,
    token_never_expires: info.never,
    token_expires_at: info.expiresAt?.toISOString() ?? null,
    token_error: info.error,
    token_checked_at: now.toISOString(),
  };
  await save(db, accountId, patch, now);

  const key = tokenAlertKey(state, patch.token_expires_at, now);
  if (key !== before.token_notified && (await claim(db, accountId, 'token_notified', key))) {
    if (key === 'invalid') {
      await notifyAccountAdmins(db, accountId, 'health_alert', 'WhatsApp access token has expired — no messages are going out', `Create a new token in Meta with expiry "Never" and save it in Settings → WhatsApp. Meta says: ${info.error ?? 'token expired'}`.slice(0, 400));
    } else if (key) {
      await notifyAccountAdmins(db, accountId, 'health_alert', `WhatsApp access token expires on ${dateIst(patch.token_expires_at!)}`, 'After that no messages will go out. Create a new token in Meta with expiry "Never" and save it in Settings → WhatsApp.');
    } else if (before.token_notified === 'invalid') {
      await notifyAccountAdmins(db, accountId, 'health_alert', 'WhatsApp access token is working again', 'Messages can be sent again. Messages that failed in between are on the Failed messages page.');
    }
  }
  return { ...before, ...patch, token_notified: key };
}

/** The newest payment decline since `since` (journeys, then inbox/broadcast sends). */
async function lastDecline(db: SupabaseClient, accountId: string, since: string): Promise<string | null> {
  const [j, m] = await Promise.all([
    db.from('journey_messages').select('created_at').eq('account_id', accountId).eq('error_code', PAYMENT_ERROR_CODE).gt('created_at', since).order('created_at', { ascending: false }).limit(1),
    db.from('messages').select('created_at, conversations!inner(account_id)').eq('conversations.account_id', accountId).eq('error_code', PAYMENT_ERROR_CODE).gt('created_at', since).order('created_at', { ascending: false }).limit(1),
  ]);
  if (j.error) throw new Error(`journey_messages: ${j.error.message}`);
  if (m.error) throw new Error(`messages: ${m.error.message}`);
  const found = [...((j.data ?? []) as { created_at: string }[]), ...((m.data ?? []) as { created_at: string }[])].map((r) => r.created_at);
  return found.length ? found.sort((a, b) => Date.parse(b) - Date.parse(a))[0] : null;
}

/** Refresh the balance estimate and look for declines; alert on a higher level. */
export async function checkBill(db: SupabaseClient, accountId: string, now = new Date()): Promise<MonitorRow | null> {
  const cfg = await loadConfig(db, accountId);
  if (!cfg) return null;
  const before = await loadRow(db, accountId);
  const dayAgo = new Date(now.getTime() - DAY_MS).toISOString();
  const since = before.bill_since && Date.parse(before.bill_since) > Date.parse(dayAgo) ? before.bill_since : dayAgo;

  const patch: Partial<MonitorRow> = {
    bill_declined_at: await lastDecline(db, accountId, since),
    bill_checked_at: now.toISOString(),
    bill_error: null,
  };
  if (before.bill_enabled && before.bill_since && cfg.waba_id && cfg.access_token && before.token_state !== 'invalid') {
    try {
      const token = decrypt(cfg.access_token);
      const from = Math.floor(Date.parse(before.bill_since) / 1000);
      const to = Math.ceil(now.getTime() / 1000);
      // Meta reports in 30-minute buckets; nothing to ask for before the first one.
      const points = to - from >= 1800 ? await fetchPricingAnalytics(cfg.waba_id, token, from, to, 'HALF_HOUR') : [];
      patch.bill_spent = Math.round(points.reduce((s, p) => s + (Number(p.cost) || 0), 0) * 100) / 100;
      if (!before.bill_currency) patch.bill_currency = await fetchWabaCurrency(cfg.waba_id, token);
    } catch (err) {
      // Keep the last known amount; the page shows that it is old.
      patch.bill_error = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    }
  }
  // "Mark as paid" pressed while this ran → its fresh start wins.
  const q = db.from('whatsapp_monitor').update({ ...patch, updated_at: now.toISOString() }).eq('account_id', accountId);
  const { data: saved, error } = await (before.bill_since ? q.eq('bill_since', before.bill_since) : q.is('bill_since', null)).select('account_id');
  if (error) throw new Error(`whatsapp_monitor: ${error.message}`);
  if (!(saved ?? []).length) return loadRow(db, accountId);

  const after = { ...before, ...patch };
  const level = billLevel(after);
  const rank: Record<string, number> = { '': 0, warn: 1, limit: 2, declined: 3 };
  const key = level === 'ok' || level === 'off' ? '' : level;
  // Only ever alert upwards; "Mark as paid" resets it.
  if (rank[key] > (rank[before.bill_notified] ?? 0) && (await claim(db, accountId, 'bill_notified', key))) {
    const amount = `${money(balanceOf(after), after.bill_currency)} of ${money(Number(after.bill_limit), after.bill_currency)}`;
    const pay = 'Pay in Meta (WhatsApp Manager → Payment settings), then press "Mark as paid" in the CRM.';
    if (key === 'declined') await notifyAccountAdmins(db, accountId, 'health_alert', 'Meta is declining WhatsApp messages — payment needed', pay);
    else if (key === 'limit') await notifyAccountAdmins(db, accountId, 'health_alert', `WhatsApp balance has reached the limit — about ${amount}`, `Meta will start declining messages. ${pay}`);
    else await notifyAccountAdmins(db, accountId, 'health_alert', `WhatsApp balance is about ${amount}`, pay);
  }
  return after;
}

/** An admin paid in Meta (balance 0) or typed in the balance Meta shows. */
export async function setBalance(db: SupabaseClient, accountId: string, userId: string, args: { balance: number; limit?: number }, now = new Date()): Promise<void> {
  await loadRow(db, accountId);
  const { error } = await db
    .from('whatsapp_monitor')
    .update({
      bill_enabled: true,
      bill_base: args.balance,
      ...(args.limit !== undefined ? { bill_limit: args.limit } : {}),
      bill_spent: 0,
      bill_since: now.toISOString(),
      bill_declined_at: null,
      bill_error: null,
      bill_notified: '',
      // Due right away, so a high opening balance alerts now.
      bill_checked_at: null,
      bill_updated_by: userId,
      updated_at: now.toISOString(),
    })
    .eq('account_id', accountId);
  if (error) throw new Error(`whatsapp_monitor: ${error.message}`);
}

export async function stopBalance(db: SupabaseClient, accountId: string, userId: string, now = new Date()): Promise<void> {
  const { error } = await db.from('whatsapp_monitor').update({ bill_enabled: false, bill_notified: '', bill_updated_by: userId, updated_at: now.toISOString() }).eq('account_id', accountId);
  if (error) throw new Error(`whatsapp_monitor: ${error.message}`);
}

const due = (at: string | null | undefined, every: number, now: Date) => !at || now.getTime() - Date.parse(at) >= every;

/** Run whatever is due for one account. Never throws. */
export async function monitorAccount(db: SupabaseClient, accountId: string, now = new Date()): Promise<string[]> {
  const errors: string[] = [];
  const attempt = async (name: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (err) {
      errors.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  let row: MonitorRow | null = null;
  await attempt('load', async () => (row = await loadRow(db, accountId)));
  const r = row as MonitorRow | null;
  if (!r) return errors;
  // -30 s: the tick runs every minute, so "5 minutes" must not slip to 6.
  if (due(r.token_checked_at, TOKEN_CHECK_MS - 30_000, now)) await attempt('token', () => checkToken(db, accountId, now));
  if (due(r.bill_checked_at, BILL_CHECK_MS - 30_000, now)) await attempt('bill', () => checkBill(db, accountId, now));
  return errors;
}

/** journeyTick: every account with WhatsApp connected. */
export async function runWhatsAppMonitor(db: SupabaseClient, now = new Date()): Promise<{ accounts: number; errors: string[] }> {
  const { data, error } = await db.from('whatsapp_config').select('account_id').not('access_token', 'is', null);
  if (error) return { accounts: 0, errors: [error.message] };
  const ids = [...new Set(((data ?? []) as { account_id: string }[]).map((c) => c.account_id).filter(Boolean))];
  const all = await Promise.all(ids.map(async (id) => (await monitorAccount(db, id, now)).map((e) => `${id.slice(0, 8)} ${e}`)));
  return { accounts: ids.length, errors: all.flat() };
}

/** What the banner and Settings card show (no secrets). */
export function monitorView(m: MonitorRow | null) {
  return {
    token: {
      state: m?.token_state ?? 'unknown',
      never_expires: m?.token_never_expires ?? false,
      expires_at: m?.token_expires_at ?? null,
      error: m?.token_error ?? null,
      checked_at: m?.token_checked_at ?? null,
    },
    bill: {
      level: m ? billLevel(m) : ('off' as BillLevel),
      enabled: m?.bill_enabled ?? false,
      balance: m ? balanceOf(m) : 0,
      tax: m ? taxOf(balanceOf(m), m.bill_currency) : 0,
      limit: Number(m?.bill_limit ?? 2000),
      currency: m?.bill_currency ?? 'INR',
      since: m?.bill_since ?? null,
      checked_at: m?.bill_checked_at ?? null,
      error: m?.bill_error ?? null,
    },
  };
}
export type MonitorView = ReturnType<typeof monitorView>;

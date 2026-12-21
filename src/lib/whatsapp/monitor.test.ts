import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => s.replace(/^enc:/, '') }));
vi.mock('@/lib/failed-messages/service', () => ({ listFailed: vi.fn() }));
vi.mock('@/lib/features-server', () => ({ accountHasFeature: async () => true }));

import { balanceOf, billLevel, checkBill, checkToken, inspectToken, monitorAccount, monitorView, runWhatsAppMonitor, setBalance, stopBalance, tokenAlertKey, type MonitorRow } from './monitor';

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let onUpdate: (() => void) | null;

const DEFAULTS: Row = {
  token_state: 'unknown', token_never_expires: false, token_expires_at: null, token_error: null, token_checked_at: null, token_notified: '',
  bill_enabled: false, bill_limit: 2000, bill_base: 0, bill_since: null, bill_spent: 0, bill_currency: null, bill_declined_at: null, bill_error: null, bill_checked_at: null, bill_notified: '',
};
const col = (r: Row, c: string) => (c === 'conversations.account_id' ? r.account_id : (r[c] ?? null));

function db(): SupabaseClient {
  return {
    from(table: string) {
      const rows = (tables[table] ??= []);
      const preds: ((r: Row) => boolean)[] = [];
      let op = 'select';
      let patch: Row = {};
      let one = false;
      const run = () => {
        if (op === 'insert') return (rows.push(...((Array.isArray(patch) ? patch : [patch]) as Row[])), { data: null, error: null });
        if (op === 'upsert') {
          if (!rows.some((r) => r.account_id === patch.account_id)) rows.push({ ...DEFAULTS, ...patch });
          return { data: null, error: null };
        }
        const hit = rows.filter((r) => preds.every((p) => p(r)));
        if (op === 'update') for (const r of hit) Object.assign(r, patch);
        const out = hit.map((r) => ({ ...r }));
        return { data: one ? (out[0] ?? null) : out, error: null };
      };
      const b: Record<string, unknown> = {
        select: () => b,
        insert: (p: Row) => ((op = 'insert'), (patch = p), b),
        upsert: (p: Row) => ((op = 'upsert'), (patch = p), b),
        update: (p: Row) => ((op = 'update'), (patch = p), onUpdate?.(), b),
        eq: (c: string, v: unknown) => (preds.push((r) => col(r, c) === v), b),
        neq: (c: string, v: unknown) => (preds.push((r) => col(r, c) !== v), b),
        is: (c: string, v: unknown) => (preds.push((r) => col(r, c) === v), b),
        not: (c: string) => (preds.push((r) => col(r, c) !== null), b),
        gt: (c: string, v: string) => (preds.push((r) => Date.parse(String(r[c])) > Date.parse(v)), b),
        order: () => b,
        limit: () => b,
        maybeSingle: () => ((one = true), b),
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
      };
      return b;
    },
  } as unknown as SupabaseClient;
}

const NOW = new Date('2026-12-19T09:00:00Z');
const later = (min: number) => new Date(NOW.getTime() + min * 60_000);
const inDays = (d: number) => Math.floor(NOW.getTime() / 1000 + d * 86400);

let debug: { status?: number; body: unknown };
let self: { status?: number; body: unknown };
let cost: number;
let pricingFails: boolean;
let calls: string[];

const row = () => tables.whatsapp_monitor[0] as unknown as MonitorRow;
const alerts = () => (tables.notifications ?? []).map((n) => `${n.user_id}:${n.title}`);

beforeEach(() => {
  debug = { body: { data: { is_valid: true, expires_at: 0 } } };
  self = { body: { id: 'pn' } };
  cost = 0;
  pricingFails = false;
  calls = [];
  onUpdate = null;
  tables = {
    whatsapp_config: [{ account_id: 'a1', phone_number_id: 'pn', waba_id: 'waba', access_token: 'enc:tok', app_id: 'app', app_secret: 'enc:sec' }],
    profiles: [
      { account_id: 'a1', user_id: 'owner', account_role: 'owner' },
      { account_id: 'a1', user_id: 'agent', account_role: 'agent' },
      { account_id: 'a2', user_id: 'other', account_role: 'owner' },
    ],
  };
  vi.stubGlobal('fetch', async (url: string) => {
    const u = decodeURIComponent(String(url));
    calls.push(u);
    const reply = (r: { status?: number; body: unknown }) => new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
    if (u.includes('/debug_token')) return reply(debug);
    if (u.includes('pricing_analytics')) {
      return pricingFails ? reply({ status: 500, body: { error: { message: 'down' } } }) : reply({ body: { pricing_analytics: { data: [{ data_points: [{ start: 1, end: 2, cost: cost / 2, volume: 1 }, { start: 2, end: 3, cost: cost / 2, volume: 1 }] }] } } });
    }
    if (u.includes('fields=currency')) return reply({ body: { currency: 'INR' } });
    return reply(self);
  });
});

describe('token', () => {
  it('never-expiring token: ok, no alert', async () => {
    await checkToken(db(), 'a1', NOW);
    expect(row()).toMatchObject({ token_state: 'ok', token_never_expires: true, token_expires_at: null });
    expect(alerts()).toEqual([]);
  });

  it('expired: alerts owners/admins of this account once, then once more when it works again', async () => {
    debug = { body: { data: { is_valid: false, error: { code: 190, message: 'Session has expired' } } } };
    await checkToken(db(), 'a1', NOW);
    await checkToken(db(), 'a1', later(5));
    expect(row()).toMatchObject({ token_state: 'invalid', token_error: 'Session has expired' });
    expect(alerts()).toEqual(['owner:WhatsApp access token has expired — no messages are going out']);
    debug = { body: { data: { is_valid: true, expires_at: 0 } } };
    await checkToken(db(), 'a1', later(10));
    expect(alerts()).toHaveLength(2);
    expect(alerts()[1]).toContain('working again');
  });

  it('two checks at the same moment alert once', async () => {
    debug = { body: { data: { is_valid: false } } };
    const d = db();
    await Promise.all([checkToken(d, 'a1', NOW), checkToken(d, 'a1', NOW)]);
    expect(alerts()).toHaveLength(1);
  });

  it('60-day token: quiet at first, then one alert at 7, 3 and 1 day(s)', async () => {
    const expires_at = inDays(60);
    debug = { body: { data: { is_valid: true, expires_at } } };
    const at = (left: number) => new Date(expires_at * 1000 - left * 86400_000);
    const seen: number[] = [];
    for (const left of [60, 8, 6.9, 5, 2.9, 2, 0.9, 0.5]) {
      await checkToken(db(), 'a1', at(left));
      seen.push(alerts().length);
    }
    expect(seen).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
    expect(row().token_state).toBe('expiring');
  });

  it('wrong app secret or Meta being down is never read as "expired"', async () => {
    debug = { status: 400, body: { error: { code: 190, message: 'Invalid OAuth access token signature' } } };
    expect(await inspectToken({ token: 't', phoneNumberId: 'pn', appId: 'a', appSecret: 'bad' })).toMatchObject({ valid: true, never: false });
    self = { status: 503, body: {} };
    expect(await monitorAccount(db(), 'a1', NOW)).toEqual([expect.stringContaining('token: token check: HTTP 503')]);
    expect(row().token_state).toBe('unknown');
    expect(alerts()).toEqual([]);
  });

  it('no app credentials: asks with the token itself', async () => {
    self = { status: 401, body: { error: { code: 190, message: 'expired' } } };
    expect(await inspectToken({ token: 't', phoneNumberId: 'pn' })).toMatchObject({ valid: false, error: 'expired' });
  });

  it('a new token saved during the check: the answer about the old one is dropped', async () => {
    debug = { body: { data: { is_valid: false } } };
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (u: string) => {
      tables.whatsapp_config[0].access_token = 'enc:new';
      return real(u);
    });
    await checkToken(db(), 'a1', NOW);
    expect(row().token_state).toBe('unknown');
    expect(alerts()).toEqual([]);
  });

  it('alert key', () => {
    expect(tokenAlertKey('ok', null, NOW)).toBe('');
    expect(tokenAlertKey('expiring', new Date(inDays(2) * 1000).toISOString(), NOW)).toBe('expiring:3');
  });
});

describe('balance', () => {
  it('855 entered + Meta charges: warns at 1600, again at 2000, once each; paid → 0 and starts over', async () => {
    await setBalance(db(), 'a1', 'owner', { balance: 855, limit: 2000 }, NOW);
    cost = 700;
    await checkBill(db(), 'a1', later(60));
    expect(balanceOf(row())).toBe(1555);
    expect(alerts()).toEqual([]);

    cost = 745;
    await checkBill(db(), 'a1', later(90));
    await checkBill(db(), 'a1', later(120));
    expect(alerts()).toEqual(['owner:WhatsApp balance is about ₹1,600 of ₹2,000']);

    cost = 1200;
    await checkBill(db(), 'a1', later(150));
    await checkBill(db(), 'a1', later(180));
    expect(alerts()).toHaveLength(2);
    expect(alerts()[1]).toContain('reached the limit');

    await setBalance(db(), 'a1', 'owner', { balance: 0 }, later(200));
    expect(row()).toMatchObject({ bill_base: 0, bill_spent: 0, bill_limit: 2000, bill_notified: '', bill_since: later(200).toISOString() });
    expect(billLevel(row())).toBe('ok');
    cost = 1700;
    await checkBill(db(), 'a1', later(300));
    expect(alerts()).toHaveLength(3);
  });

  it('only counts charges since the balance was entered, in 30-minute buckets', async () => {
    await setBalance(db(), 'a1', 'owner', { balance: 0 }, NOW);
    await checkBill(db(), 'a1', later(10));
    expect(calls.filter((c) => c.includes('pricing_analytics'))).toEqual([]);
    await checkBill(db(), 'a1', later(60));
    const c = calls.find((x) => x.includes('pricing_analytics'))!;
    expect(c).toContain(`start(${NOW.getTime() / 1000})`);
    expect(c).toContain('granularity(HALF_HOUR)');
  });

  it('a real decline (131042) alerts even when tracking is off; paid clears it', async () => {
    tables.journey_messages = [{ account_id: 'a1', error_code: 131042, created_at: NOW.toISOString() }];
    await checkBill(db(), 'a1', later(5));
    expect(billLevel(row())).toBe('declined');
    expect(alerts()).toEqual(['owner:Meta is declining WhatsApp messages — payment needed']);
    await setBalance(db(), 'a1', 'owner', { balance: 0 }, later(10));
    await checkBill(db(), 'a1', later(40));
    expect(billLevel(row())).toBe('ok');
    expect(alerts()).toHaveLength(1);
  });

  it('declines in inbox / broadcast sends count; other accounts and other errors do not', async () => {
    tables.messages = [{ account_id: 'a2', error_code: 131042, created_at: NOW.toISOString() }, { account_id: 'a1', error_code: 131049, created_at: NOW.toISOString() }];
    await checkBill(db(), 'a1', later(5));
    expect(billLevel(row())).toBe('off');
    tables.messages.push({ account_id: 'a1', error_code: 131042, created_at: NOW.toISOString() });
    await checkBill(db(), 'a1', later(40));
    expect(billLevel(row())).toBe('declined');
  });

  it('Meta report fails: keeps the last amount and says so', async () => {
    await setBalance(db(), 'a1', 'owner', { balance: 100 }, NOW);
    cost = 50;
    await checkBill(db(), 'a1', later(60));
    pricingFails = true;
    await checkBill(db(), 'a1', later(90));
    expect(balanceOf(row())).toBe(150);
    expect(monitorView(row()).bill.error).toBe('down');
  });

  it('"Mark as paid" pressed while a check runs is not overwritten', async () => {
    await setBalance(db(), 'a1', 'owner', { balance: 1900 }, NOW);
    cost = 500;
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (u: string) => {
      if (decodeURIComponent(u).includes('pricing_analytics')) await setBalance(db(), 'a1', 'owner', { balance: 0 }, later(61));
      return real(u);
    });
    await checkBill(db(), 'a1', later(60));
    expect(balanceOf(row())).toBe(0);
    expect(alerts()).toEqual([]);
  });

  it('stop tracking', async () => {
    await setBalance(db(), 'a1', 'owner', { balance: 1900 }, NOW);
    await stopBalance(db(), 'a1', 'owner', NOW);
    expect(billLevel(row())).toBe('off');
  });
});

describe('schedule', () => {
  it('token every 5 min, balance every 30 min; one account failing does not stop another', async () => {
    tables.whatsapp_config.push({ account_id: 'a2', phone_number_id: 'p2', waba_id: 'w2', access_token: 'enc:t2', app_id: null, app_secret: null });
    expect(await runWhatsAppMonitor(db(), NOW)).toEqual({ accounts: 2, errors: [] });
    const n = calls.length;
    await runWhatsAppMonitor(db(), later(2));
    expect(calls).toHaveLength(n);
    await runWhatsAppMonitor(db(), later(5));
    expect(calls).toHaveLength(n + 2);
  });

  it('the view never contains the token', async () => {
    await checkToken(db(), 'a1', NOW);
    expect(JSON.stringify(monitorView(row()))).not.toContain('tok"');
    expect(monitorView(null).token.state).toBe('unknown');
  });
});

describe('taxOf', () => {
  it('adds 18% GST on an INR balance, like Meta shows it', async () => {
    const { taxOf } = await import('./monitor');
    expect(taxOf(1211.89, 'INR')).toBe(218.14); // Meta: ₹1,211.89 + ₹218.14 estimated tax
    expect(taxOf(100, null)).toBe(18);
    expect(taxOf(100, 'USD')).toBe(0);
  });
});

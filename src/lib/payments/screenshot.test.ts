import { beforeEach, describe, expect, it, vi } from 'vitest';

const describeImageMessage = vi.fn();
const ensureTag = vi.fn(async () => 'tag-shot');
const stopRunsExitingOnTag = vi.fn(async () => 1);

vi.mock('@/lib/ai/config', () => ({ loadAiConfig: vi.fn(async () => ({ provider: 'openai', apiKey: 'k', model: 'gpt' })) }));
vi.mock('@/lib/ai/vision', () => ({ describeImageMessage: (...a: unknown[]) => describeImageMessage(...a) }));
vi.mock('@/lib/payments/tracking', () => ({
  ensureTag: (...a: unknown[]) => ensureTag(...(a as [])),
  stopRunsExitingOnTag: (...a: unknown[]) => stopRunsExitingOnTag(...(a as [])),
}));

import { handlePaymentScreenshot, isSuccessfulPaymentReceipt, PAYMENT_SCREENSHOT_TAG } from './screenshot';
import { isWeekendDate } from '@/lib/webinars/server';

/** Minimal chainable Supabase fake that records writes. */
function fakeDb(opts: { recentClaims?: number } = {}) {
  const writes: { table: string; op: string; row?: unknown }[] = [];
  const rpcs: { fn: string; args: Record<string, unknown> }[] = [];
  const from = (table: string) => {
    const b: Record<string, unknown> = {};
    const chain = () => b;
    for (const m of ['select', 'eq', 'like', 'gte', 'in', 'order', 'limit']) b[m] = chain;
    b.upsert = (row: unknown) => (writes.push({ table, op: 'upsert', row }), Promise.resolve({ error: null }));
    b.maybeSingle = async () => ({ data: table === 'contacts' ? { assigned_caller_id: 'caller-1' } : null });
    b.then = (res: (v: unknown) => unknown) => res({ count: table === 'notifications' ? opts.recentClaims ?? 0 : 0, data: [] });
    return b;
  };
  const rpc = async (fn: string, args: Record<string, unknown>) => (rpcs.push({ fn, args }), { error: null });
  return { db: { from, rpc } as never, writes, rpcs };
}

const ARGS = { accountId: 'acct', contactId: 'c1', conversationId: 'conv1', messageId: 'm1', ownerUserId: 'owner' };

describe('isSuccessfulPaymentReceipt', () => {
  it('a successful receipt', () => {
    expect(isSuccessfulPaymentReceipt('PAYMENT RECEIPT: ₹4,999 paid to Revibe via UPI on 3 Dec, Successful.')).toBe(true);
    expect(isSuccessfulPaymentReceipt('Payment receipt: Rs 2000 to Swapnil Gautam, completed')).toBe(true);
  });
  it('failed / pending / declined receipts are not payments', () => {
    for (const d of [
      'PAYMENT RECEIPT: ₹4,999 to Revibe — Payment Failed.',
      'PAYMENT RECEIPT: ₹4,999 to Revibe, status pending.',
      'PAYMENT RECEIPT: transaction declined by bank',
      'PAYMENT RECEIPT: ₹4,999, processing',
      'PAYMENT RECEIPT: amount refunded',
    ])
      expect(isSuccessfulPaymentReceipt(d), d).toBe(false);
  });
  it('other images are not payments', () => {
    expect(isSuccessfulPaymentReceipt('A photo of a plate of food.')).toBe(false);
    expect(isSuccessfulPaymentReceipt('Screenshot of a webinar Zoom link.')).toBe(false);
    expect(isSuccessfulPaymentReceipt(null)).toBe(false);
  });
});

describe('handlePaymentScreenshot', () => {
  beforeEach(() => {
    describeImageMessage.mockReset();
    ensureTag.mockClear();
    stopRunsExitingOnTag.mockClear();
  });

  it('successful receipt → payment_screenshot tag, journey stopped, caller alerted', async () => {
    describeImageMessage.mockResolvedValue('PAYMENT RECEIPT: ₹4,999 paid to Revibe, successful.');
    const { db, writes, rpcs } = fakeDb();
    expect(await handlePaymentScreenshot(db, ARGS)).toBe(true);
    expect(ensureTag).toHaveBeenCalledWith(db, 'acct', 'owner', PAYMENT_SCREENSHOT_TAG);
    expect(writes).toContainEqual({ table: 'contact_tags', op: 'upsert', row: { contact_id: 'c1', tag_id: 'tag-shot' } });
    expect(stopRunsExitingOnTag).toHaveBeenCalledWith(db, expect.objectContaining({ contactId: 'c1', tagId: 'tag-shot' }));
    expect(rpcs).toEqual([
      {
        fn: 'notify_callback_owner',
        args: expect.objectContaining({ p_contact_id: 'c1', p_caller: 'caller-1', p_type: 'payment_click', p_title: expect.stringMatching(/^Says they paid \(sent a payment screenshot\)/) }),
      },
    ]);
  });

  it('only one alert per 24h (already alerted) — still tagged', async () => {
    describeImageMessage.mockResolvedValue('PAYMENT RECEIPT: ₹4,999 paid, successful.');
    const { db, rpcs } = fakeDb({ recentClaims: 1 });
    expect(await handlePaymentScreenshot(db, ARGS)).toBe(true);
    expect(stopRunsExitingOnTag).toHaveBeenCalled();
    expect(rpcs).toEqual([]);
  });

  it('a failed receipt or another image → nothing happens', async () => {
    for (const d of ['PAYMENT RECEIPT: ₹4,999 — failed', 'A selfie', null]) {
      describeImageMessage.mockResolvedValue(d);
      const { db, writes, rpcs } = fakeDb();
      expect(await handlePaymentScreenshot(db, ARGS)).toBe(false);
      expect(writes).toEqual([]);
      expect(rpcs).toEqual([]);
    }
    expect(ensureTag).not.toHaveBeenCalled();
  });

  it('never throws', async () => {
    describeImageMessage.mockRejectedValue(new Error('boom'));
    const { db } = fakeDb();
    expect(await handlePaymentScreenshot(db, ARGS)).toBe(false);
  });
});

describe('webinar day rule', () => {
  it('Sunday uses the afternoon (3 PM) timings; Saturday is an 8 PM day like Mon–Fri', () => {
    expect(isWeekendDate('2026-12-06')).toBe(true); // Sunday
    expect(isWeekendDate('2026-12-05')).toBe(false); // Saturday
    expect(isWeekendDate('2026-12-07')).toBe(false); // Monday
  });
});

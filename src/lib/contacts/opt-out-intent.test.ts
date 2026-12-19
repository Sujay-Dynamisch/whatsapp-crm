import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/features-server', () => ({ accountHasFeature: vi.fn(async () => true) }));
vi.mock('@/lib/ai/config', () => ({ loadAiConfig: vi.fn(async () => ({ apiKey: 'k', provider: 'groq', model: 'm' })) }));
vi.mock('@/lib/contacts/unsubscribe', () => ({
  OPT_OUT_REVIEW_TAG: 'opt_out_review',
  tagContactAsUnsubscribed: vi.fn(async () => true),
  tagContactForOptOutReview: vi.fn(async () => true),
}));

import { loadAiConfig } from '@/lib/ai/config';
import { tagContactAsUnsubscribed, tagContactForOptOutReview } from '@/lib/contacts/unsubscribe';
import { decideOptOut, detectOptOut, parseOptOut, worthCheckingOptOut } from './opt-out-intent';

let tags: string[] = [];
const updates: unknown[] = [];
const rpc = vi.fn(async () => ({ error: null }));
const db = {
  rpc,
  from(table: string) {
    const rows = table === 'contact_tags' ? tags.map((name) => ({ tags: { name } })) : [];
    const q: Record<string, unknown> = {
      then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(ok),
      maybeSingle: async () => ({ data: { assigned_caller_id: 'caller-1' }, error: null }),
      update: (u: unknown) => (updates.push({ table, u }), q),
    };
    for (const k of ['select', 'eq', 'order', 'limit']) q[k] = () => q;
    return q;
  },
} as never;
const input = { accountId: 'a', contactId: 'c', conversationId: 'v', waMessageId: 'w', text: 'Will call if interested, leave it for now' };

beforeEach(() => {
  tags = [];
  updates.length = 0;
  vi.clearAllMocks();
});

describe('worthCheckingOptOut', () => {
  it('skips menu numbers, emojis and everyday replies', () => {
    for (const t of ['1', '👍👍', 'ok', 'Thank you!', 'Hello', 'Ready to Join']) expect(worthCheckingOptOut(t)).toBe(false);
  });
  it('checks real sentences in any language', () => {
    for (const t of ['Not interested', 'message mat karo', 'मुझे नहीं करना']) expect(worthCheckingOptOut(t)).toBe(true);
  });
});

describe('decideOptOut', () => {
  it('opts out only when clear, asks a person when not', () => {
    expect(decideOptOut({ intent: 'stop_contact', confidence: 0.9 }, false)).toBe('opted_out');
    expect(decideOptOut({ intent: 'stop_contact', confidence: 0.6 }, false)).toBe('review');
    expect(decideOptOut({ intent: 'unsure', confidence: 0.95 }, false)).toBe('review');
    expect(decideOptOut({ intent: 'unsure', confidence: 0.2 }, false)).toBe('none');
    expect(decideOptOut({ intent: 'other', confidence: 1 }, false)).toBe('none');
    expect(decideOptOut(null, false)).toBe('none');
  });
  it('a customer only opts out by asking for no contact', () => {
    expect(decideOptOut({ intent: 'not_interested', confidence: 0.95 }, true)).toBe('review');
    expect(decideOptOut({ intent: 'stop_contact', confidence: 0.95 }, true)).toBe('opted_out');
  });
});

it('parses fenced JSON and rejects anything else', () => {
  expect(parseOptOut('```json\n{"intent":"not_interested","confidence":0.9}\n```')).toEqual({ intent: 'not_interested', confidence: 0.9 });
  expect(parseOptOut('sure')).toBeNull();
  expect(parseOptOut('{"intent":"maybe"}')).toBeNull();
});

describe('detectOptOut', () => {
  it('tags the contact, ends the parked run and tells the caller', async () => {
    expect(await detectOptOut(db, input, async () => ({ intent: 'stop_contact', confidence: 0.95 }))).toBe('opted_out');
    expect(tagContactAsUnsubscribed).toHaveBeenCalledWith(db, 'a', 'c', undefined);
    expect(updates).toEqual([{ table: 'journey_enrollments', u: expect.objectContaining({ status: 'exited' }) }]);
    expect(rpc).toHaveBeenCalledWith('notify_callback_owner', expect.objectContaining({ p_caller: 'caller-1', p_type: 'lead_returned' }));
  });
  it('changes nothing for an ordinary message, an AI error, a slow AI or no AI', async () => {
    expect(await detectOptOut(db, input, async () => ({ intent: 'other', confidence: 0.99 }))).toBe('none');
    expect(await detectOptOut(db, input, async () => { throw new Error('quota'); })).toBe('none');
    expect(await detectOptOut(db, input, () => new Promise(() => {}), 10)).toBe('none');
    vi.mocked(loadAiConfig).mockResolvedValueOnce(null);
    expect(await detectOptOut(db, input, async () => ({ intent: 'stop_contact', confidence: 1 }))).toBe('none');
    expect(tagContactAsUnsubscribed).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
  });
  it('unsure: asks the caller once, and the journey keeps running', async () => {
    const unsure = async () => ({ intent: 'unsure' as const, confidence: 0.8 });
    expect(await detectOptOut(db, input, unsure)).toBe('review');
    expect(tagContactForOptOutReview).toHaveBeenCalledTimes(1);
    expect(tagContactAsUnsubscribed).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
    expect(rpc).toHaveBeenCalledTimes(1);
    tags = ['opt_out_review'];
    expect(await detectOptOut(db, input, unsure)).toBe('review');
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it('does not ask the AI again for someone already opted out', async () => {
    tags = ['unsubscribe'];
    const classify = vi.fn();
    expect(await detectOptOut(db, input, classify)).toBe('none');
    expect(classify).not.toHaveBeenCalled();
  });
});

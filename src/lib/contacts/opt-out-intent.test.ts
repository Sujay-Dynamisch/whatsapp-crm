import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/features-server', () => ({ accountHasFeature: vi.fn(async () => true) }));
vi.mock('@/lib/ai/config', () => ({ loadAiConfig: vi.fn(async () => ({ apiKey: 'k', provider: 'groq', model: 'm' })) }));
vi.mock('@/lib/contacts/unsubscribe', () => ({ tagContactAsUnsubscribed: vi.fn(async () => true) }));

import { loadAiConfig } from '@/lib/ai/config';
import { tagContactAsUnsubscribed } from '@/lib/contacts/unsubscribe';
import { detectOptOut, isOptOut, parseOptOut, worthCheckingOptOut } from './opt-out-intent';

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

describe('isOptOut', () => {
  it('needs a confident answer', () => {
    expect(isOptOut({ intent: 'stop_contact', confidence: 0.9 }, false)).toBe(true);
    expect(isOptOut({ intent: 'stop_contact', confidence: 0.6 }, false)).toBe(false);
    expect(isOptOut({ intent: 'other', confidence: 1 }, false)).toBe(false);
    expect(isOptOut(null, false)).toBe(false);
  });
  it('a customer only opts out by asking for no contact', () => {
    expect(isOptOut({ intent: 'not_interested', confidence: 0.95 }, true)).toBe(false);
    expect(isOptOut({ intent: 'stop_contact', confidence: 0.95 }, true)).toBe(true);
  });
});

it('parses fenced JSON and rejects anything else', () => {
  expect(parseOptOut('```json\n{"intent":"not_interested","confidence":0.9}\n```')).toEqual({ intent: 'not_interested', confidence: 0.9 });
  expect(parseOptOut('sure')).toBeNull();
  expect(parseOptOut('{"intent":"maybe"}')).toBeNull();
});

describe('detectOptOut', () => {
  it('tags the contact, ends the parked run and tells the caller', async () => {
    expect(await detectOptOut(db, input, async () => ({ intent: 'stop_contact', confidence: 0.95 }))).toBe(true);
    expect(tagContactAsUnsubscribed).toHaveBeenCalledWith(db, 'a', 'c', undefined);
    expect(updates).toEqual([{ table: 'journey_enrollments', u: expect.objectContaining({ status: 'exited' }) }]);
    expect(rpc).toHaveBeenCalledWith('notify_callback_owner', expect.objectContaining({ p_caller: 'caller-1' }));
  });
  it('changes nothing for an ordinary message, an AI error, a slow AI or no AI', async () => {
    expect(await detectOptOut(db, input, async () => ({ intent: 'other', confidence: 0.99 }))).toBe(false);
    expect(await detectOptOut(db, input, async () => { throw new Error('quota'); })).toBe(false);
    expect(await detectOptOut(db, input, () => new Promise(() => {}), 10)).toBe(false);
    vi.mocked(loadAiConfig).mockResolvedValueOnce(null);
    expect(await detectOptOut(db, input, async () => ({ intent: 'stop_contact', confidence: 1 }))).toBe(false);
    expect(tagContactAsUnsubscribed).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
  });
  it('does not ask the AI again for someone already opted out', async () => {
    tags = ['unsubscribe'];
    const classify = vi.fn();
    expect(await detectOptOut(db, input, classify)).toBe(false);
    expect(classify).not.toHaveBeenCalled();
  });
});

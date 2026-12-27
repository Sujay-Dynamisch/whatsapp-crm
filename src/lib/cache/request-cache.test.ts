import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { cachedGet, changesData, clearRequestCache, setCacheOwner, supabaseFetch } from './request-cache';

const REST = 'https://x.supabase.co/rest/v1/';
let n = 0;
const net = vi.fn(async (..._a: unknown[]) => new Response(JSON.stringify({ n: ++n }), { status: 200 }));
const body = async (r: Response | Promise<Response>) => ((await (await r).json()) as { n: number }).n;

beforeEach(() => {
  n = 0;
  net.mockClear();
  vi.stubGlobal('fetch', net);
  setCacheOwner(null);
  setCacheOwner('user-1');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('browser request cache', () => {
  it('reuses a fresh answer, asks again when it is old or the cache is skipped', async () => {
    vi.useFakeTimers();
    expect(await body(cachedGet('/api/a', { freshMs: 1000 }))).toBe(1);
    expect(await body(cachedGet('/api/a', { freshMs: 1000 }))).toBe(1);
    expect(await body(cachedGet('/api/a', { freshMs: 1000, cache: false }))).toBe(2);
    vi.advanceTimersByTime(1500);
    const stale = vi.fn();
    expect(await body(cachedGet('/api/a', { freshMs: 1000, onStale: stale }))).toBe(3);
    expect(stale).toHaveBeenCalledWith({ n: 2 });
  });

  it('sends the same question once when asked twice at the same time', async () => {
    const both = await Promise.all([body(cachedGet('/api/a', { freshMs: 1000 })), body(cachedGet('/api/a', { freshMs: 1000 }))]);
    expect(both).toEqual([1, 1]);
    expect(net).toHaveBeenCalledTimes(1);
  });

  it('never gives one person the answers of another, and keeps nothing when signed out', async () => {
    await cachedGet('/api/a', { freshMs: 1000 });
    setCacheOwner('user-2');
    expect(await body(cachedGet('/api/a', { freshMs: 1000 }))).toBe(2);
    setCacheOwner(null);
    expect(await body(cachedGet('/api/a', { freshMs: 1000 }))).toBe(3);
    expect(await body(cachedGet('/api/a', { freshMs: 1000 }))).toBe(4);
  });

  it('does not keep errors, nor an answer asked for before a change', async () => {
    net.mockResolvedValueOnce(new Response('no', { status: 500 }));
    expect((await cachedGet('/api/a', { freshMs: 1000 })).status).toBe(500);
    const slow = cachedGet('/api/a', { freshMs: 1000 });
    clearRequestCache();
    expect(await body(slow)).toBe(1);
    expect(await body(cachedGet('/api/a', { freshMs: 1000 }))).toBe(2);
  });

  it('reuses tag lists but always asks for leads and messages, and a write empties it', async () => {
    const ask = (path: string, init?: RequestInit) => supabaseFetch(REST + path, init);
    expect(await body(ask('tags?select=*'))).toBe(1);
    expect(await body(ask('tags?select=*'))).toBe(1);
    expect(await body(ask('contacts?select=*'))).toBe(2);
    expect(await body(ask('contacts?select=*'))).toBe(3);
    await ask('contact_tags', { method: 'POST', body: '{}' });
    expect(await body(ask('tags?select=*'))).toBe(5);
    await ask('rpc/touch_presence', { method: 'POST', body: '{}' });
    expect(await body(ask('tags?select=*'))).toBe(5);
  });

  it('a slow old answer does not replace a newer one', async () => {
    let finish!: (r: Response) => void;
    net.mockImplementationOnce(() => new Promise((ok) => (finish = ok)));
    const slow = cachedGet('/api/a', { freshMs: 1000 });
    const fresh = await body(cachedGet('/api/a', { freshMs: 1000, cache: false }));
    finish(new Response('{"n":99}'));
    expect(await body(slow)).toBe(99);
    expect(await body(cachedGet('/api/a', { freshMs: 1000 }))).toBe(fresh);
  });

  it('knows which of our requests change data', () => {
    const o = 'https://app.test';
    expect(changesData('/api/payments', 'POST', o)).toBe(true);
    expect(changesData('/api/whatsapp/send', 'POST', o)).toBe(true);
    expect(changesData('/api/payments', 'GET', o)).toBe(false);
    expect(changesData('/api/ai/chats/1', 'PATCH', o)).toBe(false);
    expect(changesData('https://other.test/api/x', 'POST', o)).toBe(false);
  });
});

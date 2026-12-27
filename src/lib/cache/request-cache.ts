// ============================================================
// Short-lived browser cache for reads, so going back to a page or opening a
// dialog doesn't ask the server again for what we just got.
//
// Safe by design:
//   - memory only: nothing is written to disk, so a reload, crash or logout
//     leaves no customer data behind;
//   - kept per signed-in person, emptied on sign-out or another sign-in;
//   - emptied after EVERY change made in this browser (any tab), so one
//     change shows everywhere; live updates and Refresh skip it;
//   - failed answers and very large ones are never kept.
// The server and the database still check every request that is made.
// ============================================================

interface Entry {
  /** Order in which it was asked: a slow old answer never replaces a newer one. */
  asked: number;
  at: number;
  body: string;
  status: number;
  headers: [string, string][];
}

const entries = new Map<string, Entry>();
const running = new Map<string, Promise<Entry | null>>();
const MAX_ENTRIES = 80;
const MAX_BODY = 3_000_000;
/** Older than this is not even shown while the new answer loads. */
const STALE_MS = 10 * 60_000;

/** Goes up with every clear: an answer asked for before a change is not kept after it. */
let generation = 0;
let asks = 0;
let owner: string | null = null;
let channel: BroadcastChannel | null = null;

export function clearRequestCache(tellOtherTabs = true): void {
  generation++;
  entries.clear();
  running.clear();
  if (tellOtherTabs) channel?.postMessage('clear');
}

/** Who is signed in. Another person (or nobody) starts with an empty cache. */
export function setCacheOwner(userId: string | null): void {
  if (userId === owner) return;
  owner = userId;
  clearRequestCache(false);
}

const toResponse = (e: Entry) => new Response(e.status === 204 ? null : e.body, { status: e.status, headers: e.headers });

async function load(key: string, ask: () => Promise<Response>): Promise<{ entry: Entry | null; response: Response }> {
  const born = generation;
  const asked = ++asks;
  const res = await ask();
  if (!res.ok || res.status === 204) return { entry: null, response: res };
  const body = await res.text();
  // The body is already unpacked; these two describe the packed one.
  const headers = [...res.headers].filter(([k]) => !/^content-(encoding|length)$/i.test(k)) as [string, string][];
  const entry: Entry = { asked, at: Date.now(), body, status: res.status, headers };
  if (born === generation && owner && body.length <= MAX_BODY && !((entries.get(key)?.asked ?? 0) > asked)) {
    entries.delete(key);
    entries.set(key, entry);
    if (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!);
  }
  return { entry, response: toResponse(entry) };
}

/** Answer from the cache when younger than `freshMs`; the same question asked twice at once goes out once. */
export async function cached(key: string, freshMs: number, ask: () => Promise<Response>): Promise<Response> {
  const hit = entries.get(key);
  if (hit && Date.now() - hit.at < freshMs) return toResponse(hit);
  // Asked to skip the cache: an answer already on its way may be too old.
  const same = freshMs > 0 ? running.get(key) : undefined;
  if (same) {
    const e = await same;
    if (e) return toResponse(e);
  }
  const work = load(key, ask);
  const shared = work.then((r) => r.entry, () => null);
  running.set(key, shared);
  try {
    return (await work).response;
  } finally {
    if (running.get(key) === shared) running.delete(key);
  }
}

export interface GetOptions {
  /** Don't ask again within this time. */
  freshMs: number;
  /** false: always ask (Refresh, live updates, after a change). */
  cache?: boolean;
  /** Older data to show while the new answer loads. */
  onStale?: (json: never) => void;
  /** Same question under a changing URL (a range that ends "now"). */
  key?: string;
}

/** fetch() for one of our own GET APIs. */
export function cachedGet(url: string, { freshMs, cache = true, onStale, key = url }: GetOptions): Promise<Response> {
  if (cache && onStale) {
    const old = entries.get(key);
    const age = old ? Date.now() - old.at : Infinity;
    if (old && age >= freshMs && age < STALE_MS) onStale(JSON.parse(old.body) as never);
  }
  return cached(key, cache ? freshMs : 0, () => fetch(url));
}

// ------------------------------------------------------------ Supabase reads
/** Lists that change rarely and are read by many screens. */
const LISTS = new Set(['tags', 'custom_fields', 'message_templates', 'profiles', 'callers', 'accounts']);
/** Read-only functions about the signed-in person. */
const READS = new Set(['my_permissions', 'my_caller_restricted']);
/** Functions called from the browser that change nothing the screens show. */
const HARMLESS = new Set([...READS, 'touch_presence', 'filter_contacts_by_tags']);
const LIST_FRESH_MS = 60_000;

/** The browser Supabase client's fetch: reuses the lists above, notices changes. */
export async function supabaseFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const at = url.indexOf('/rest/v1/');
  if (at < 0) return fetch(input, init);
  const name = url.slice(at + 9).split('?')[0];
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const rpc = name.startsWith('rpc/') ? name.slice(4) : null;

  if (!(input instanceof Request) && (rpc ? READS.has(rpc) : method === 'GET' && LISTS.has(name))) {
    const h = new Headers(init?.headers);
    const key = ['sb', method, url, h.get('range'), h.get('prefer'), h.get('accept'), h.get('authorization'), init?.body ?? ''].join('|');
    return cached(key, LIST_FRESH_MS, () => fetch(input, init));
  }
  const res = await fetch(input, init);
  if (method !== 'GET' && method !== 'HEAD' && !(rpc && HARMLESS.has(rpc))) clearRequestCache();
  return res;
}

/** POSTs of ours that change no CRM data. */
const HARMLESS_API = /^\/api\/(ai\/(assistant|playground|chats|draft)|messages\/translate)(\/|$)/;

/** Does this request to our own server change data? */
export function changesData(url: string, method: string, origin: string): boolean {
  if (/^(GET|HEAD|OPTIONS)$/i.test(method)) return false;
  const u = new URL(url, origin);
  return u.origin === origin && u.pathname.startsWith('/api/') && !HARMLESS_API.test(u.pathname);
}

/** Once per tab: empty the cache after any change sent to our own API. Returns the undo. */
export function watchChanges(): () => void {
  const real = window.fetch;
  const watching: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (!changesData(url, method, window.location.origin)) return real(input, init);
    try {
      return await real(input, init);
    } finally {
      // Also after an error: the server may have done part of it.
      clearRequestCache();
    }
  };
  window.fetch = watching;
  if (typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel('crm-request-cache');
    channel.onmessage = () => clearRequestCache(false);
  }
  return () => {
    if (window.fetch === watching) window.fetch = real;
    channel?.close();
    channel = null;
  };
}

/** For a cache key: a range that ends "now" stays the same question for 5 minutes. */
export const rangeKey = (from: Date, to: Date) => [from, to].map((d) => Math.round(d.getTime() / 300_000)).join('-');

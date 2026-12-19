// ============================================================
// Reads one page of registrations from the website.
//
// journeyTick runs on Google Cloud, whose outgoing address changes, and
// the website doesn't answer some of those addresses (Dec 2026: the same
// server copy failed every time while others worked). So when the website
// can't be reached directly, the page is read through our own site
// (POST /api/internal/lead-feed), which connects from elsewhere.
//
// LEAD_SYNC_RELAY_URL (that route's full URL) turns this on; the call is
// signed with the BROADCAST_SCHEDULER_SECRET both sides already have.
// ============================================================

import { SCHEDULER_SECRET_HEADER } from '@/lib/broadcast-scheduling/config';

export const PAGE_SIZE = 50;
export const MAX_PAGES = 5;
const TRIES = 3;
/** With the second way on: keeps a dead website within journeyTick's minute. */
const TRIES_WITH_RELAY = 2;

export interface Registration {
  _id: string;
  fullName?: string;
  whatsappNumber?: string;
  city?: string;
  email?: string;
  createdAt: string;
}

export interface SourcePage {
  data?: Registration[];
  totalPages?: number;
}

/** The website answered, but not with the page. */
class SourceResponseError extends Error {
  constructor(readonly status: number) {
    super(`source responded ${status}`);
  }
  /** A 4xx won't change by asking again. */
  get refused() {
    return this.status < 500 && this.status !== 429;
  }
  /** May be about where we ask from, so another address can still get it. */
  get blocked() {
    return this.status === 403 || this.status === 429;
  }
}

export function sourceErrorText(err: unknown): string {
  const cause = (err as { cause?: { code?: string } } | null)?.cause?.code;
  return `${err instanceof Error ? err.message : String(err)}${cause ? ` (${cause})` : ''}`;
}

/** One direct try. */
export async function readSourcePage(sourceUrl: string, page: number): Promise<SourcePage> {
  const url = new URL(sourceUrl);
  url.searchParams.set('page', String(page));
  url.searchParams.set('limit', String(PAGE_SIZE));
  const token = process.env.LEAD_SYNC_SOURCE_TOKEN;
  const res = await fetch(url, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new SourceResponseError(res.status);
  return await res.json();
}

async function readThroughSite(relayUrl: string, secret: string, accountId: string, page: number): Promise<SourcePage> {
  const res = await fetch(relayUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [SCHEDULER_SECRET_HEADER]: secret },
    body: JSON.stringify({ account_id: accountId, page }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`our site responded ${res.status}`);
  return await res.json();
}

/** Reads pages for one run; remembers when the direct way is closed. */
export function sourceReader(accountId: string, sourceUrl: string) {
  const relayUrl = process.env.LEAD_SYNC_RELAY_URL?.trim();
  const secret = process.env.BROADCAST_SCHEDULER_SECRET?.trim();
  const tries = relayUrl && secret ? TRIES_WITH_RELAY : TRIES;
  const reader = {
    /** True once a page had to be read through our site. */
    relayed: false,
    async read(page: number): Promise<SourcePage> {
      let asked = false;
      const throughSite = async (): Promise<SourcePage | null> => {
        if (!relayUrl || !secret || asked) return null;
        asked = true;
        try {
          const body = await readThroughSite(relayUrl, secret, accountId, page);
          reader.relayed = true;
          return body;
        } catch (err) {
          console.warn(`[lead-sync] reading through our site failed: ${sourceErrorText(err)}`);
          return null;
        }
      };

      if (reader.relayed) {
        const body = await throughSite();
        if (body) return body;
      }
      for (let attempt = 1; ; attempt++) {
        try {
          return await readSourcePage(sourceUrl, page);
        } catch (err) {
          const answer = err instanceof SourceResponseError ? err : null;
          console.warn(`[lead-sync] try ${attempt} of ${tries} failed: ${sourceErrorText(err)}`);
          // No answer, or blocked: go around once, rather than wait on the same road.
          if (!answer || answer.blocked) {
            const body = await throughSite();
            if (body) return body;
          }
          if (answer?.refused) throw err;
          if (attempt >= tries) throw new Error(sourceErrorText(err));
        }
      }
    },
  };
  return reader;
}

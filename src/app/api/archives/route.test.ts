import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
let role: 'owner' | 'admin' | 'agent' | 'viewer';
let scoped: boolean;
let rows: Row[];
let signed: string[];
const preview = vi.fn();
const run = vi.fn();

class ForbiddenError extends Error {
  status = 403 as const;
}

function rls() {
  return {
    rpc: async (fn: string) => (fn === 'my_caller_restricted' ? { data: scoped, error: null } : { data: null, error: null }),
    from: () => {
      const preds: ((r: Row) => boolean)[] = [];
      let single = false;
      const b: Record<string, unknown> = {
        select: () => b,
        order: () => b,
        limit: () => b,
        eq: (c: string, v: unknown) => (preds.push((r) => r[c] === v), b),
        maybeSingle: () => ((single = true), b),
        then: (res: (v: unknown) => unknown) => {
          // RLS: only the signed-in account's rows.
          const hit = rows.filter((r) => r.account_id === 'acct' && preds.every((p) => p(r)));
          return Promise.resolve({ data: single ? (hit[0] ?? null) : hit, error: null }).then(res);
        },
      };
      return b;
    },
  };
}

vi.mock('@/lib/auth/account', () => ({
  getCurrentAccount: async () => ({ supabase: rls(), accountId: 'acct', userId: 'u1', role }),
  requireRole: async (min: string) => {
    const rank = { viewer: 1, agent: 2, admin: 3, owner: 4 } as const;
    if (rank[role] < rank[min as keyof typeof rank]) throw new ForbiddenError('Insufficient role');
    return { supabase: rls(), accountId: 'acct', userId: 'u1', role };
  },
  toErrorResponse: (e: unknown) => {
    if (e instanceof ForbiddenError) return NextResponse.json({ error: e.message }, { status: 403 });
    return NextResponse.json({ error: 'internal' }, { status: 500 });
  },
}));
vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => ({
    storage: {
      from: (bucket: string) => ({
        createSignedUrl: async (path: string, secs: number) => {
          signed.push(`${bucket}:${path}:${secs}`);
          return { data: { signedUrl: `https://signed/${path}` }, error: null };
        },
      }),
    },
  }),
}));
vi.mock('@/lib/archive/leads', async (orig) => ({
  ...(await orig<typeof import('@/lib/archive/leads')>()),
  previewArchive: (...a: unknown[]) => preview(...a),
  runArchive: (...a: unknown[]) => run(...a),
}));

import { GET, POST } from './route';
import { GET as DOWNLOAD } from './[id]/download/route';

const ID = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';
const post = (body: unknown) => POST(new Request('http://x/api/archives', { method: 'POST', body: JSON.stringify(body) }));
const download = (id: string) => DOWNLOAD(new Request('http://x'), { params: Promise.resolve({ id }) });

beforeEach(() => {
  role = 'admin';
  scoped = false;
  signed = [];
  preview.mockReset().mockResolvedValue({ leads: 2, messages: 3, idleDays: 60, more: false });
  run.mockReset().mockResolvedValue({ leads: 2, messages: 3, idleDays: 60, more: false, archiveId: ID, filePath: 'acct/x.csv.gz', bytes: 10 });
  rows = [
    { id: ID, account_id: 'acct', file_path: 'acct/leads-1.csv.gz', created_at: '2027-03-01', bytes: 10, leads: 2, messages: 3, idle_days: 60 },
    { id: OTHER, account_id: 'other', file_path: 'other/leads-1.csv.gz', created_at: '2027-03-01', bytes: 10, leads: 1, messages: 1, idle_days: 60 },
  ];
});

describe('GET /api/archives', () => {
  it('lists only this account’s files; admins can run; unscoped members can download', async () => {
    const res = await GET();
    const body = await res.json();
    expect(body.archives.map((a: Row) => a.id)).toEqual([ID]);
    expect(body).toMatchObject({ canRun: true, canDownload: true });
  });

  it('agents cannot run; scoped callers cannot download', async () => {
    role = 'agent';
    scoped = true;
    const body = await (await GET()).json();
    expect(body).toMatchObject({ canRun: false, canDownload: false });
  });
});

describe('POST /api/archives', () => {
  it('admin preview → counts only (run not called)', async () => {
    const res = await post({ action: 'preview' });
    expect(await res.json()).toEqual({ leads: 2, messages: 3, idleDays: 60, more: false });
    expect(preview).toHaveBeenCalledWith(expect.anything(), 'acct');
    expect(run).not.toHaveBeenCalled();
  });

  it('admin run → archives for this account as this user', async () => {
    const res = await post({ action: 'run' });
    expect((await res.json()).archiveId).toBe(ID);
    expect(run).toHaveBeenCalledWith(expect.anything(), { accountId: 'acct', userId: 'u1' });
  });

  it('agents cannot preview or run (403); bad action → 400', async () => {
    role = 'agent';
    expect((await post({ action: 'run' })).status).toBe(403);
    expect(run).not.toHaveBeenCalled();
    role = 'admin';
    expect((await post({ action: 'delete-everything' })).status).toBe(400);
  });
});

describe('GET /api/archives/[id]/download', () => {
  it('own archive → 5-minute signed link to the private bucket', async () => {
    const res = await download(ID);
    expect(await res.json()).toEqual({ url: 'https://signed/acct/leads-1.csv.gz' });
    expect(signed).toEqual(['lead-archives:acct/leads-1.csv.gz:300']);
  });

  it('another account’s archive → 404; scoped caller → 403; bad id → 400', async () => {
    expect((await download(OTHER)).status).toBe(404);
    scoped = true;
    expect((await download(ID)).status).toBe(403);
    scoped = false;
    expect((await download('nope')).status).toBe(400);
    expect(signed).toEqual([]);
  });
});

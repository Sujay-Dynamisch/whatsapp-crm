import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ requireRole: vi.fn(), optOut: vi.fn(), keep: vi.fn(), resub: vi.fn() }));
vi.mock('@/lib/auth/account', () => ({
  requireRole: h.requireRole,
  toErrorResponse: () => new Response('{}', { status: 403 }),
}));
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => 'admin' }));
vi.mock('@/lib/contacts/opt-out-intent', () => ({ optOutContact: h.optOut }));
vi.mock('@/lib/contacts/unsubscribe', () => ({ removeOptOutReviewTag: h.keep, removeUnsubscribeTag: h.resub }));

import { POST } from './route';

const post = (body: unknown) =>
  POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ id: 'c1' }) });

beforeEach(() => {
  vi.clearAllMocks();
  h.requireRole.mockResolvedValue({ accountId: 'a1', userId: 'u1' });
});

describe('POST /api/contacts/[id]/opt-out', () => {
  it('runs each action inside the signed-in account', async () => {
    expect((await post({ action: 'opt_out' })).status).toBe(200);
    expect(h.optOut).toHaveBeenCalledWith('admin', { accountId: 'a1', contactId: 'c1', ownerUserId: 'u1' });
    await post({ action: 'keep' });
    expect(h.keep).toHaveBeenCalledWith('admin', 'a1', 'c1');
    await post({ action: 'resubscribe' });
    expect(h.resub).toHaveBeenCalledWith('admin', 'a1', 'c1');
    expect(h.requireRole).toHaveBeenCalledWith('agent');
  });
  it('rejects an unknown action and someone without access', async () => {
    expect((await post({ action: 'x' })).status).toBe(400);
    h.requireRole.mockRejectedValueOnce(new Error('no'));
    expect((await post({ action: 'opt_out' })).status).toBe(403);
    expect(h.optOut).not.toHaveBeenCalled();
  });
});

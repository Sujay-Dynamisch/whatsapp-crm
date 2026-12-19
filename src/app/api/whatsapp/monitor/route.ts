// ============================================================
// /api/whatsapp/monitor (owners / admins, migration 118)
//   GET  — access-token state + estimated unpaid Meta balance; drives the
//          warning strip and the Settings → WhatsApp card
//   POST — { action: 'mark_paid' }                    paid in Meta → 0
//          { action: 'set_balance', balance, limit }  what Meta shows now
//          { action: 'stop_balance' }                 stop tracking
//          { action: 'check' }                        ask Meta now
// ============================================================

import { after, NextResponse } from 'next/server';

import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { checkBill, checkToken, monitorAccount, monitorView, setBalance, stopBalance, type MonitorRow } from '@/lib/whatsapp/monitor';

export const maxDuration = 60;

/** journeyTick checks every 5 min; older than this means it isn't running. */
const STALE_MS = 10 * 60_000;
const MAX_AMOUNT = 10_000_000;

async function view(db: ReturnType<typeof supabaseAdmin>, accountId: string) {
  const { data, error } = await db.from('whatsapp_monitor').select('*').eq('account_id', accountId).maybeSingle();
  if (error) throw error;
  return (data as MonitorRow | null) ?? null;
}

export async function GET() {
  try {
    const { accountId } = await requireRole('admin');
    const db = supabaseAdmin();
    const row = await view(db, accountId);
    if (!row?.token_checked_at || Date.now() - Date.parse(row.token_checked_at) > STALE_MS) {
      after(() => monitorAccount(db, accountId));
    }
    return NextResponse.json(monitorView(row));
  } catch (error) {
    return toErrorResponse(error);
  }
}

const amount = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 && n <= MAX_AMOUNT ? Math.round(n * 100) / 100 : null;
};

export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin');
    const body = (await request.json().catch(() => ({}))) as { action?: string; balance?: unknown; limit?: unknown };
    const db = supabaseAdmin();

    if (body.action === 'mark_paid') {
      await setBalance(db, accountId, userId, { balance: 0 });
    } else if (body.action === 'set_balance') {
      const balance = amount(body.balance);
      const limit = amount(body.limit);
      if (balance === null || !limit) return NextResponse.json({ error: 'Enter the balance and a limit above 0.' }, { status: 400 });
      await setBalance(db, accountId, userId, { balance, limit });
    } else if (body.action === 'stop_balance') {
      await stopBalance(db, accountId, userId);
    } else if (body.action === 'check') {
      await checkToken(db, accountId);
    } else {
      return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
    }
    // The change is saved; Meta being slow must not turn it into an error.
    if (body.action !== 'stop_balance') {
      await checkBill(db, accountId).catch((err: unknown) => console.error('[whatsapp/monitor] balance check:', err instanceof Error ? err.message : err));
    }
    return NextResponse.json(monitorView(await view(db, accountId)));
  } catch (error) {
    return toErrorResponse(error);
  }
}

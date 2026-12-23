// ============================================================
// Who may use the AI Playground, and the callers' daily limit.
//
//   admin  — owners / admins: Assistant over all data, no limit
//   caller — scoped callers (086 my_caller_restricted): Playground only,
//            data limited to their own assigned leads, 10 messages a day
//   member — everyone else: only "Test my bot" (as before), no limit
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import { ForbiddenError, getCurrentAccount, type AccountContext } from '@/lib/auth/account';
import { hasMinRole } from '@/lib/auth/roles';
import { supabaseAdmin } from '@/lib/ai/admin-client';
import { isScopedCaller } from '@/lib/callers/scope';

export const CALLER_DAILY_MESSAGES = 10;

export type PlaygroundScope = 'admin' | 'caller' | 'member';

export interface PlaygroundAccess extends AccountContext {
  scope: PlaygroundScope;
}

export async function getPlaygroundAccess(): Promise<PlaygroundAccess> {
  const ctx = await getCurrentAccount();
  if (hasMinRole(ctx.role, 'admin')) return { ...ctx, scope: 'admin' };
  if (await isScopedCaller(ctx.supabase)) return { ...ctx, scope: 'caller' };
  return { ...ctx, scope: 'member' };
}

/** Members (not callers) keep the old rule for the bot test: agent+. */
export function requireBotTester(a: PlaygroundAccess): void {
  if (a.scope === 'member' && !hasMinRole(a.role, 'agent')) throw new ForbiddenError();
}

/** Today in India (the limit resets at midnight IST, same as the SQL). */
export function istDay(now = Date.now()): string {
  return new Date(now + 330 * 60_000).toISOString().slice(0, 10);
}

export async function messagesLeft(accountId: string, userId: string, db: SupabaseClient = supabaseAdmin()): Promise<number> {
  const { data } = await db
    .from('ai_playground_usage')
    .select('messages')
    .eq('account_id', accountId)
    .eq('user_id', userId)
    .eq('day', istDay())
    .maybeSingle();
  return Math.max(0, CALLER_DAILY_MESSAGES - ((data?.messages as number | undefined) ?? 0));
}

/** Count one message. Returns messages left after it, or -1 when the limit is reached. */
export async function spendMessage(accountId: string, userId: string, db: SupabaseClient = supabaseAdmin()): Promise<number> {
  const { data, error } = await db.rpc('use_ai_playground_message', { p_account: accountId, p_user: userId, p_limit: CALLER_DAILY_MESSAGES });
  if (error) throw new Error(`playground usage: ${error.message}`);
  return typeof data === 'number' ? data : -1;
}

/** The AI failed — the caller got nothing, so give the message back. Never throws. */
export async function giveBackMessage(accountId: string, userId: string, db: SupabaseClient = supabaseAdmin()): Promise<void> {
  const { error } = await db.rpc('give_back_ai_playground_message', { p_account: accountId, p_user: userId });
  if (error) console.warn('[ai playground] give back failed:', error.message);
}

export const limitReachedBody = {
  error: `You've used your ${CALLER_DAILY_MESSAGES} AI messages for today. They reset at midnight.`,
  code: 'daily_limit',
};

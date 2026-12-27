// ============================================================
// Who has full control in Payments: delete a payment, remove a card,
// export, trash. Everyone else with the Payments area can add and edit.
//   all  owners / admins: every lead
//   own  callers (086) whose role can edit Payments: their own leads only
//        (each route still checks the lead through the RLS client)
// ============================================================

import type { AccountContext } from '@/lib/auth/account';
import { hasMinRole } from '@/lib/auth/roles';
import { isScopedCaller } from '@/lib/callers/scope';

export async function paymentControl(ctx: Pick<AccountContext, 'role' | 'supabase'>): Promise<'all' | 'own' | null> {
  if (hasMinRole(ctx.role, 'admin')) return 'all';
  if (!hasMinRole(ctx.role, 'agent') || !(await isScopedCaller(ctx.supabase))) return null;
  const { data } = await ctx.supabase.rpc('my_area_level', { p_area: 'payments' });
  return Number(data) >= 2 ? 'own' : null;
}

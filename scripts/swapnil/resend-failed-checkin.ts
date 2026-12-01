// One-off: leads whose post-webinar check-in failed because the
// sg_post_webinar_checkin template was edited in Meta (2 variables, 1 sent).
// Their runs wait at reply_menu without ever getting the check-in. Re-run the
// check-in step (it now sends the approved Utility sg_webinar_followup) at
// the next 7:00 AM IST, the journey's normal check-in time.
// Run AFTER `seed-journey.ts --rebuild`.
//   npx jiti scripts/swapnil/resend-failed-checkin.ts           (dry run)
//   npx jiti scripts/swapnil/resend-failed-checkin.ts --apply
import { connect, ACCOUNT_ID } from './common';

/** Next 7:00 AM IST (01:30 UTC) from now. */
function next7amIst(now = new Date()): Date {
  const t = new Date(now);
  t.setUTCHours(1, 30, 0, 0);
  if (t <= now) t.setUTCDate(t.getUTCDate() + 1);
  return t;
}

async function main() {
  const apply = process.argv.includes('--apply');
  const db = await connect();
  const { data: failed } = await db
    .from('journey_messages')
    .select('contact_id')
    .eq('account_id', ACCOUNT_ID)
    .eq('template_name', 'sg_post_webinar_checkin')
    .eq('status', 'failed')
    .ilike('error_title', 'Body has 2%');
  const ids = [...new Set((failed ?? []).map((r) => r.contact_id as string))];
  const at = next7amIst();
  let n = 0;
  for (const id of ids) {
    const { data: run } = await db
      .from('journey_enrollments')
      .select('id')
      .eq('contact_id', id)
      .eq('status', 'waiting')
      .eq('current_node_id', 'reply_menu')
      .maybeSingle();
    if (!run) continue;
    n++;
    if (apply) {
      await db
        .from('journey_enrollments')
        .update({ current_node_id: 't3_checkin', wait_kind: null, locked_at: null, next_run_at: at.toISOString() })
        .eq('id', run.id)
        .eq('status', 'waiting')
        .eq('current_node_id', 'reply_menu');
    }
  }
  console.log(`${apply ? 'Scheduled' : 'Would schedule'} ${n} check-ins for ${at.toISOString()} (7:00 AM IST); ${ids.length} affected leads.`);
}
main().then(() => process.exit(0), (e) => (console.error(e), process.exit(1)));

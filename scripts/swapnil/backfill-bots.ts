// One-off / re-runnable: tag contacts whose conversations (last 30 days)
// match the bot rules in src/lib/contacts/bot-detect.ts at any point, stop
// their AI auto-reply and live journey runs. The live webhook check only
// looks at the last 24h, so it can't see older bot conversations.
//   npx jiti scripts/swapnil/backfill-bots.ts            (dry run)
//   npx jiti scripts/swapnil/backfill-bots.ts --apply
import { connect, ACCOUNT_ID } from './common';
import { BOT_REASON, BOT_TAG, scoreBot, type ChatMessage } from '../../src/lib/contacts/bot-detect';

async function main() {
  const apply = process.argv.includes('--apply');
  const db = await connect();
  const since = new Date(Date.now() - 30 * 864e5).toISOString();
  const convs: { id: string; contact_id: string }[] = [];
  for (let lo = 0; ; lo += 1000) {
    const { data } = await db.from('conversations').select('id, contact_id').eq('account_id', ACCOUNT_ID).gte('last_message_at', since).range(lo, lo + 999);
    convs.push(...((data ?? []) as never[]));
    if (!data || data.length < 1000) break;
  }
  let tagId: string | null = null;
  if (apply) {
    const { data: t } = await db.from('tags').select('id').eq('account_id', ACCOUNT_ID).ilike('name', BOT_TAG).maybeSingle();
    tagId = (t?.id as string | undefined) ?? null;
    if (!tagId) {
      const { data: acct } = await db.from('accounts').select('owner_user_id').eq('id', ACCOUNT_ID).single();
      const { data: made } = await db.from('tags').insert({ account_id: ACCOUNT_ID, user_id: acct?.owner_user_id ?? null, name: BOT_TAG, color: '#9333ea' }).select('id').single();
      tagId = made!.id as string;
    }
  }
  let n = 0;
  for (const c of convs) {
    const { data: msgs } = await db.from('messages').select('sender_type, content_type, content_text, created_at').eq('conversation_id', c.id).gte('created_at', since).order('created_at').limit(400);
    const m = (msgs ?? []) as ChatMessage[];
    const hit = m.filter((x) => x.sender_type === 'customer').map((x) => scoreBot(m, new Date(Date.parse(x.created_at) + 1))).find((v) => v.bot);
    if (!hit) continue;
    n++;
    const { data: ct } = await db.from('contacts').select('name, phone').eq('id', c.contact_id).single();
    console.log(`${apply ? 'TAGGED' : 'would tag'}  ${ct?.phone}  ${ct?.name ?? ''}  — ${hit.reason}`);
    if (!apply) continue;
    await db.from('contact_tags').upsert({ contact_id: c.contact_id, tag_id: tagId }, { onConflict: 'contact_id,tag_id', ignoreDuplicates: true });
    await db.from('conversations').update({ ai_autoreply_disabled: true }).eq('id', c.id);
    await db
      .from('journey_enrollments')
      .update({ status: 'exited', wait_kind: null, locked_at: null, next_run_at: null, last_error: BOT_REASON, completed_at: new Date().toISOString() })
      .eq('contact_id', c.contact_id)
      .eq('status', 'waiting');
  }
  console.log(`${n} bot conversation(s)${apply ? ' tagged' : ''}.`);
}
main().then(() => process.exit(0), (e) => (console.error(e), process.exit(1)));

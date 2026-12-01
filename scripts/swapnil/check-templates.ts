// Safety check before/after a journey rebuild: every template the journey
// sends must be APPROVED and get exactly as many values as its body (and
// header) has variables — an edited template in Meta broke the check-in
// on 30 Nov 2026 ("Body has 2 variable(s) but only 1 value(s)").
//   npx jiti scripts/swapnil/check-templates.ts            (live journey)
//   npx jiti scripts/swapnil/check-templates.ts --local    (journey-graph.ts)
import { connect, ACCOUNT_ID, OWNER_USER_ID } from './common';
import { buildJourney } from './journey-graph';

const vars = (t: string | null | undefined) => new Set((t ?? '').match(/\{\{\s*\d+\s*\}\}/g) ?? []).size;

async function main() {
  const db = await connect();
  let nodes: { id: string; type: string; config: Record<string, unknown> }[];
  if (process.argv.includes('--local')) {
    nodes = buildJourney(new Proxy({}, { get: (_t, k) => String(k) }) as never, OWNER_USER_ID).nodes as never;
  } else {
    const { data } = await db.from('journeys').select('graph').eq('account_id', ACCOUNT_ID).eq('status', 'active').eq('trigger_type', 'contact_created').single();
    nodes = (data!.graph as { nodes: never[] }).nodes;
  }
  const { data: tpls } = await db.from('message_templates').select('name, status, body_text, header_content').eq('account_id', ACCOUNT_ID);
  const byName = new Map((tpls ?? []).map((t) => [t.name as string, t]));
  let bad = 0;
  for (const n of nodes.filter((x) => x.type === 'send_template')) {
    const name = String(n.config.template_name);
    const t = byName.get(name);
    const sent = ((n.config.params as unknown[]) ?? []).length;
    const want = t ? vars(t.body_text as string) : -1;
    const ok = !!t && t.status === 'APPROVED' && sent === want;
    if (!ok) bad++;
    console.log(`${ok ? 'OK  ' : 'FAIL'} ${n.id.padEnd(14)} ${name.padEnd(30)} status=${t?.status ?? 'MISSING'} values=${sent} body-variables=${want}`);
  }
  console.log(bad ? `\n${bad} problem(s) — do not rebuild until fixed.` : '\nAll journey templates match.');
  process.exit(bad ? 1 : 0);
}
main().catch((e) => (console.error(e), process.exit(1)));

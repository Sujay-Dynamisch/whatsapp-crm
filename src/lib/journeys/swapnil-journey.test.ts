import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';

// Features are on for the test account unless a test switches one off.
const features = vi.hoisted(() => ({ off: new Set<string>() }));
vi.mock('@/lib/features-server', () => ({ accountHasFeature: async (_db: unknown, _acct: string, f: string) => !features.off.has(f) }));

import {
  DAY_END_HOUR,
  DAY_START_HOUR,
  NURTURE_HOUR,
  TAGS,
  buildJourney,
  realignedNurtureTime,
  nurtureOffsetMin,
  NURTURE_SPREAD_MIN,
  type TagIds,
  TESTIMONIAL_VIDEOS,
} from '../../../scripts/swapnil/journey-graph';
import { triggerColumns } from './api';
import { dispatchJourneyInbound, dispatchJourneyTrigger, restartJourneysOnReregistration } from './dispatch';
import { runJourneyTick, type JourneyDeps, type JourneyRow } from './engine';
import { validateGraph, type JourneyGraph, type NodeConfigs } from './graph';
import { isUnsubscribeText } from '@/lib/contacts/unsubscribe';
import { handleNoAnswer, returnToNurture, runCallbackFollowUps, startFollowUp } from '@/lib/callbacks/followups';

// ============================================================
// End-to-end runs of Swapnil Gautam's webinar journey (the graph the
// seed script writes), against an in-memory database and a simulated
// clock, checked against "Swapnil Gautam_Lead Lifecycle Flow.pdf" and
// SG_WhatsApp_Templates.pdf.
// ============================================================

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let seq = 0;
let clock: Date;

function fakeDb(): SupabaseClient {
  return {
    from(table: string) {
      const rows = (tables[table] ??= []);
      const preds: ((r: Row) => boolean)[] = [];
      let op: 'select' | 'update' | 'insert' | 'delete' = 'select';
      let patch: Row | null = null;
      let inserted: Row[] = [];
      let head = false;
      let single = false;
      let returning = false;
      let limitN = Infinity;
      let offsetN = 0;
      let ignoreDup = false;

      const run = () => {
        if (op === 'insert' && table === 'payment_link_state') {
          // Unique (account_id, idem_key), like the real table.
          const fresh = inserted.filter((r) => !rows.some((x) => x.account_id === r.account_id && x.idem_key === r.idem_key));
          if (fresh.length < inserted.length && !ignoreDup) return { data: null, error: { code: '23505', message: 'duplicate key' } };
          inserted = fresh;
        }
        if (op === 'insert') {
          for (const r of inserted) {
            if (
              table === 'journey_enrollments' &&
              rows.some(
                (x) =>
                  x.journey_id === r.journey_id &&
                  x.contact_id === r.contact_id &&
                  (x.status === 'active' || x.status === 'waiting')
              )
            ) {
              return { data: null, error: { code: '23505', message: 'duplicate key' } };
            }
          }
          const added = inserted.map((r) => ({ id: `id-${++seq}`, context: {}, steps_taken: 0, ...r }));
          rows.push(...added);
          const data = returning ? added.map((r) => ({ ...r })) : null;
          return { data: single ? (data?.[0] ?? null) : data, error: null };
        }
        const hit = rows.filter((r) => preds.every((p) => p(r)));
        if (op === 'update') {
          for (const r of hit) Object.assign(r, patch);
          return { data: returning ? hit.map((r) => ({ ...r })) : null, error: null };
        }
        if (op === 'delete') {
          tables[table] = rows.filter((r) => !hit.includes(r));
          return { data: null, error: null };
        }
        if (head) return { data: null, count: hit.length, error: null };
        const data = hit.slice(offsetN, offsetN + limitN).map((r) => structuredClone(r));
        if (single) return { data: data[0] ?? null, error: null };
        return { data, error: null };
      };

      const b: Record<string, unknown> = {
        select: (_c?: string, o?: { head?: boolean }) => {
          if (op !== 'select') returning = true;
          if (o?.head) head = true;
          return b;
        },
        insert: (r: Row | Row[]) => ((op = 'insert'), (inserted = Array.isArray(r) ? r : [r]), b),
        upsert: (r: Row | Row[], o?: { ignoreDuplicates?: boolean }) => ((op = 'insert'), (ignoreDup = Boolean(o?.ignoreDuplicates)), (inserted = Array.isArray(r) ? r : [r]), b),
        update: (p: Row) => ((op = 'update'), (patch = p), b),
        delete: () => ((op = 'delete'), b),
        eq: (c: string, v: unknown) => (preds.push((r) => readPath(r, c) === v), b),
        in: (c: string, vs: unknown[]) => (preds.push((r) => vs.includes(r[c])), b),
        gte: (c: string, v: string) => (preds.push((r) => r[c] != null && String(r[c]) >= v), b),
        lte: (c: string, v: string) => (preds.push((r) => r[c] != null && String(r[c]) <= v), b),
        gt: (c: string, v: string) => (preds.push((r) => r[c] != null && String(r[c]) > v), b),
        is: (c: string, v: unknown) => (preds.push((r) => (r[c] ?? null) === v), b),
        ilike: (c: string, v: string) => (preds.push((r) => String(r[c] ?? '').toLowerCase() === v.toLowerCase()), b),
        limit: (n: number) => ((limitN = n), b),
        range: (from: number, to: number) => ((offsetN = from), (limitN = to - from + 1), b),
        order: () => b,
        single: () => ((single = true), b),
        maybeSingle: () => ((single = true), b),
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
      };
      return b;
    },
    rpc: async (fn: string) => {
      if (fn === 'claim_scheduled_journeys') return { data: [], error: null };
      if (fn !== 'claim_journey_enrollments') throw new Error(fn);
      const nowIso = clock.toISOString();
      const due = (tables.journey_enrollments ?? []).filter((e) => e.status === 'waiting' && String(e.next_run_at) <= nowIso);
      for (const e of due) Object.assign(e, { status: 'active', locked_at: nowIso });
      return { data: due.map((e) => structuredClone(e)), error: null };
    },
  } as unknown as SupabaseClient;
}
const db = () => fakeDb();

// ------------------------------------------------------------------
// IST helpers
// ------------------------------------------------------------------
const H = 3_600_000;
const IST = 5.5 * H;
/** "2026-11-02 10:00" IST → Date. */
/** Column or PostgREST JSON path (`context->nodes->schedule->>start_iso`). */
function readPath(r: Record<string, unknown>, c: string): unknown {
  if (!c.includes('->')) return r[c];
  return c.split(/->>?/).reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), r);
}
const ist = (s: string) => new Date(Date.parse(`${s.replace(' ', 'T')}:00+05:30`));
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = (n: number) => String(n).padStart(2, '0');
/** Date → "Mon 02 14:00" (IST). */
const label = (d: Date) => {
  const x = new Date(d.getTime() + IST);
  return `${DAYS[x.getUTCDay()]} ${pad(x.getUTCDate())} ${pad(x.getUTCHours())}:${pad(x.getUTCMinutes())}`;
};
const istHour = (d: Date) => new Date(d.getTime() + IST).getUTCHours() + new Date(d.getTime() + IST).getUTCMinutes() / 60;

// ------------------------------------------------------------------
// Side effects + Meta behaviour
// ------------------------------------------------------------------
interface Sent {
  at: Date;
  kind: 'template' | 'text' | 'media';
  name: string;
  params?: string[];
  text?: string;
}
let sent: Sent[];
/** Return an Error to make Meta refuse this template send. */
let metaRule: (name: string, at: Date) => Error | null;

const TAG_IDS = Object.fromEntries(TAGS.map((t) => [t, `tag-${t}`])) as TagIds;
const TAG_NAMES = new Map<string, string>([...TAGS.map((t) => [`tag-${t}`, t] as [string, string]), ['tag-unsub', 'unsubscribe']]);
const LINKS = { webinar: 'https://zoom.example/webinar', pay: 'https://pay.example/revibe' };

const deps: JourneyDeps = {
  now: () => clock,
  sendTemplate: async (_ctx, cfg) => {
    const err = metaRule(cfg.template_name, clock);
    if (err) throw err;
    sent.push({ at: clock, kind: 'template', name: cfg.template_name, params: cfg.params ?? [] });
    return { whatsapp_message_id: `wamid-${sent.length}`, content_text: `${cfg.template_name} body` };
  },
  sendText: async (_ctx, text) => {
    sent.push({ at: clock, kind: 'text', name: 'text', text });
    return { whatsapp_message_id: `wamid-${sent.length}` };
  },
  sendButtons: async (_ctx, cfg) => {
    sent.push({ at: clock, kind: 'text', name: 'text', text: `${cfg.text} [${cfg.buttons.map((b) => b.title).join(' | ')}]` });
    return { whatsapp_message_id: `wamid-${sent.length}` };
  },
  sendList: async (_ctx, cfg) => {
    sent.push({ at: clock, kind: 'text', name: 'list', text: `${cfg.header ? `*${cfg.header}* ` : ''}${cfg.text} {${cfg.rows.map((r) => r.title).join(' | ')}}` });
    return { whatsapp_message_id: `wamid-${sent.length}` };
  },
  sendMedia: async (_ctx, cfg) => {
    sent.push({ at: clock, kind: 'media', name: 'media', text: `${cfg.caption ?? ''} ${cfg.url}` });
    return { whatsapp_message_id: `wamid-${sent.length}` };
  },
  addTag: async (ctx, tagId) => addTag(ctx.contactId, tagId),
};

function addTag(contactId: string, tagId: string) {
  if (tables.contact_tags.some((r) => r.contact_id === contactId && r.tag_id === tagId)) return;
  tables.contact_tags.push({ id: `ct-${++seq}`, contact_id: contactId, tag_id: tagId, tags: { name: TAG_NAMES.get(tagId) ?? tagId } });
  // Database trigger (migration 058): the callback tag opens one request.
  if (tagId === TAG_IDS.callback_requested && !tables.callback_requests.some((r) => r.contact_id === contactId && r.status !== 'done')) {
    tables.callback_requests.push({
      id: `cb-${++seq}`, account_id: 'acct', contact_id: contactId, conversation_id: `conv${contactId.slice(1)}`, status: 'new',
      note: null, no_answer_count: 0, requested_at: clock.toISOString(), handled_at: null, reminded_at: null,
    });
  }
}
const hasTag = (name: (typeof TAGS)[number] | 'unsubscribe', contactId = 'c1') =>
  tables.contact_tags.some((r) => r.contact_id === contactId && TAG_NAMES.get(String(r.tag_id)) === name);

// ------------------------------------------------------------------
// Journey + driver
// ------------------------------------------------------------------
// The 11 AM spread (fixed minute per lead) is off in most tests so their times read 11:00; its own tests turn it on.
let nurtureSpreadMin = 1;
function journey(): JourneyRow {
  const graph = buildJourney(TAG_IDS, 'owner', { nurtureSpreadMin });
  const settings = graph.nodes.find((n) => n.id === 'settings')!;
  (settings.config as NodeConfigs['set_variable']).assignments = [
    { key: 'webinar_link', value: LINKS.webinar },
    { key: 'payment_link', value: LINKS.pay },
    { key: 'testimonials_text', value: 'Testimonials: Priya lost 8 kg; Rahul got fit.' },
    { key: 'faq_text', value: 'FAQ: instalments are available.' },
  ];
  const row = {
    id: 'j1',
    account_id: 'acct',
    name: 'Webinar Funnel — Swapnil Gautam',
    status: 'active',
    ...triggerColumns(graph),
    graph,
    allow_reentry: false,
    created_by: 'owner',
  } as unknown as JourneyRow;
  tables.journeys = [row as unknown as Row];
  return row;
}

/** A lead registers on the website at `when` (IST): contact created + journey started. */
async function register(when: string, contactId = 'c1') {
  clock = ist(when);
  const contact = tables.contacts.find((c) => c.id === contactId)!;
  contact.created_at_ist = `${when}:00`;
  await dispatchJourneyTrigger(
    db(),
    { accountId: 'acct', contactId, trigger: 'contact_created', source: 'api', data: { source: 'api', registration_id: `reg-${when}` } },
    deps
  );
}

/** Does the lead read our messages? (Meta engagement — see marketing_engaged.) */
let leadReads = true;

/** Earliest pending engine event (a wait ending or a template retry). */
function nextDue(): number | null {
  const times = [
    ...tables.journey_enrollments.filter((e) => e.status === 'waiting').map((e) => Date.parse(String(e.next_run_at))),
    ...(tables.journey_messages ?? [])
      .filter((m) => m.status === 'failed' && !m.resolved && m.next_retry_at)
      .map((m) => Date.parse(String(m.next_retry_at))),
  ].filter(Number.isFinite);
  return times.length ? Math.min(...times) : null;
}

/** Let time pass to `when` (IST), running the every-minute tick whenever something is due (10 s late). */
async function runUntil(when: string | Date) {
  const target = typeof when === 'string' ? ist(when) : when;
  for (let guard = 0; guard < 500; guard++) {
    const due = nextDue();
    if (due === null || due > target.getTime()) break;
    clock = new Date(Math.max(clock.getTime(), due) + 10_000);
    // The lead reads what reached them (status webhook) — unless a test says otherwise.
    if (leadReads) for (const m of tables.journey_messages ?? []) if (m.status === 'sent') m.status = 'read';
    const report = await runJourneyTick(db(), deps);
    expect(report.errors).toEqual([]);
  }
  if (clock < target) clock = target;
}

/** The lead sends a WhatsApp message at `when` (IST) — same order as the webhook. */
async function reply(text: string, when?: string, contactId = 'c1') {
  if (when) await runUntil(when);
  const conv = tables.conversations.find((c) => c.contact_id === contactId)!;
  tables.messages.push({ id: `m-${++seq}`, conversation_id: conv.id, sender_type: 'customer', created_at: clock.toISOString() });
  conv.last_customer_message_at = clock.toISOString();
  await dispatchJourneyInbound(db(), { accountId: 'acct', contactId, text }, deps);
  if (isUnsubscribeText(text)) addTag(contactId, 'tag-unsub');
}

/** A template button tap (quick reply): text and button title are the same. */
async function tap(button: string, when?: string, contactId = 'c1') {
  if (when) await runUntil(when);
  const conv = tables.conversations.find((c) => c.contact_id === contactId)!;
  tables.messages.push({ id: `m-${++seq}`, conversation_id: conv.id, sender_type: 'customer', created_at: clock.toISOString() });
  conv.last_customer_message_at = clock.toISOString();
  await dispatchJourneyInbound(db(), { accountId: 'acct', contactId, text: button, buttonText: button }, deps);
}

/** Let the 1-minute "videos arrive" pause (tv_pause) pass. */
const settle = () => runUntil(new Date(clock.getTime() + 2 * 60_000));

const run = (contactId = 'c1') =>
  tables.journey_enrollments.filter((e) => e.contact_id === contactId).at(-1) as Row & { status: string; current_node_id: string };
/** "Mon 02 14:00 sg_webinar_session_reminder" lines. */
const log = (from = 0) => sent.slice(from).map((s) => `${label(s.at)} ${s.kind === 'text' ? `text:${s.text!.split('\n')[0]}` : s.name}`);
const templates = (name: string) => sent.filter((s) => s.name === name);

beforeEach(() => {
  leadReads = true;
  nurtureSpreadMin = 1;
  features.off.clear();
  // Legacy callback behaviour; caller management (086/087) has its own tests.
  features.off.add('caller_management');
  seq = 0;
  sent = [];
  metaRule = () => null;
  clock = ist('2026-11-01 00:00');
  tables = {
    contacts: [
      { id: 'c1', account_id: 'acct', name: 'Asha', phone: '+919800000001' },
      { id: 'c2', account_id: 'acct', name: 'Ravi', phone: '+919800000002' },
    ],
    conversations: [
      { id: 'conv1', account_id: 'acct', contact_id: 'c1', last_customer_message_at: null },
      { id: 'conv2', account_id: 'acct', contact_id: 'c2', last_customer_message_at: null },
    ],
    profiles: [
      { user_id: 'owner', account_id: 'acct', account_role: 'owner' },
      { user_id: 'agent', account_id: 'acct', account_role: 'agent' },
    ],
    tags: TAGS.map((t) => ({ id: `tag-${t}`, account_id: 'acct', name: t })),
    callback_requests: [],
    notifications: [],
    messages: [],
    contact_tags: [],
    journey_enrollments: [],
    journey_events: [],
    journey_messages: [],
    message_templates: [
      { id: 'tpl-b', user_id: 'owner', account_id: 'acct', name: 'sg_registration_status', language: 'en_US', body_text: 'Hi {{1}}, still thinking?' },
    ],
  };
  journey();
});

// ============================================================
// The graph itself
// ============================================================
describe('graph', () => {
  it('is valid, under the step limit, and every template gets the PDF’s number of variables', () => {
    const g: JourneyGraph = buildJourney(TAG_IDS, 'owner');
    expect(validateGraph(g)).toEqual([]);
    expect(g.nodes.length).toBeLessThanOrEqual(150);
    // {{n}} count per template in SG_WhatsApp_Templates.pdf.
    const expected: Record<string, number> = {
      sg_registration_confirmed: 4,
      sg_webinar_session_reminder: 5,
      sg_webinar_followup: 2,
      sg_webinar_session_rebooked: 4,
      // Not in the PDF: Webinar Schedule "session changed" (097).
      sg_webinar_session_changed: 4,
      // Also the Stage D (Testimonial Nurture) template since 087.
      sg_payment_pending: 1,
      sg_registration_status: 2,
      // Not in the PDF: the "we tried calling you" follow-up (migration 059).
      sg_callback_missed: 1,
    };
    const used = g.nodes.filter((n) => n.type === 'send_template');
    expect(new Set(used.map((n) => (n.config as NodeConfigs['send_template']).template_name))).toEqual(new Set(Object.keys(expected)));
    for (const n of used) {
      const c = n.config as NodeConfigs['send_template'];
      expect(c.params?.length, c.template_name).toBe(expected[c.template_name]);
    }
  });

  it('stops the run on paid / manually_closed / customer / payment_screenshot (kill switch)', () => {
    const t = buildJourney(TAG_IDS, 'owner').nodes.find((n) => n.type === 'trigger')!.config as NodeConfigs['trigger'];
    expect(t.exit_tag_ids).toEqual([TAG_IDS.paid, TAG_IDS.manually_closed, TAG_IDS.customer, TAG_IDS.payment_screenshot]);
    expect(t.contact_source).toBe('api');
  });
});

// ============================================================
// Registration → Msg 1–3 → check-in, per cutoff rule
// ============================================================
describe('registration schedule (cutoffs: Mon–Sat 2 PM, Sunday 12 PM)', () => {
  const firstFour = async (when: string, until: string) => {
    await register(when);
    await runUntil(until);
    return log().slice(0, 4);
  };

  it('weekday before 2 PM → same-day 8 PM webinar; Msg 1 at once, one reminder at 7 PM (no 2 PM reminder), check-in 7 AM', async () => {
    expect(await firstFour('2026-11-02 10:00', '2026-11-03 08:00')).toEqual([
      'Mon 02 10:00 sg_registration_confirmed',
      'Mon 02 19:00 sg_webinar_session_reminder',
      'Tue 03 07:00 sg_webinar_followup',
    ]);
    const [msg1, reminder] = sent;
    expect(msg1.params).toEqual(['Asha', 'Mon, 2 Nov 2026', '8:00 PM IST', LINKS.webinar]);
    expect(reminder.params).toEqual(['Asha', 'starting in 1 hour', 'Mon, 2 Nov 2026', '8:00 PM IST', LINKS.webinar]);
  });

  it('registers at 12 AM → Msg 1 goes out at 12 AM (not held for daytime)', async () => {
    expect(await firstFour('2026-11-03 00:00', '2026-11-04 08:00')).toEqual([
      'Tue 03 00:00 sg_registration_confirmed',
      'Tue 03 19:00 sg_webinar_session_reminder',
      'Wed 04 07:00 sg_webinar_followup',
    ]);
  });

  it('weekday after 2 PM → next day’s 8 PM webinar', async () => {
    expect(await firstFour('2026-11-03 15:30', '2026-11-05 08:00')).toEqual([
      'Tue 03 15:30 sg_registration_confirmed',
      'Wed 04 19:00 sg_webinar_session_reminder',
      'Thu 05 07:00 sg_webinar_followup',
    ]);
    expect(sent[0].params?.[1]).toBe('Wed, 4 Nov 2026');
  });

  it('Friday after 2 PM → Saturday’s 8 PM webinar with weekday timings', async () => {
    expect(await firstFour('2026-11-06 16:00', '2026-11-08 08:00')).toEqual([
      'Fri 06 16:00 sg_registration_confirmed',
      'Sat 07 19:00 sg_webinar_session_reminder',
      'Sun 08 07:00 sg_webinar_followup',
    ]);
    expect(sent[0].params?.slice(1, 3)).toEqual(['Sat, 7 Nov 2026', '8:00 PM IST']);
    expect(sent[1].params?.[1]).toBe('starting in 1 hour');
  });

  it('Saturday before 2 PM → same-day 8 PM webinar (Saturday is no longer a 3 PM day)', async () => {
    expect(await firstFour('2026-11-07 13:00', '2026-11-08 08:00')).toEqual([
      'Sat 07 13:00 sg_registration_confirmed',
      'Sat 07 19:00 sg_webinar_session_reminder',
      'Sun 08 07:00 sg_webinar_followup',
    ]);
    expect(sent[0].params?.slice(1, 3)).toEqual(['Sat, 7 Nov 2026', '8:00 PM IST']);
  });

  it('Saturday after 2 PM → Sunday’s 3 PM webinar with Sunday timings', async () => {
    expect(await firstFour('2026-11-07 15:00', '2026-11-09 08:00')).toEqual([
      'Sat 07 15:00 sg_registration_confirmed',
      'Sun 08 14:00 sg_webinar_session_reminder',
      'Mon 09 07:00 sg_webinar_followup',
    ]);
    expect(sent[0].params?.slice(1, 3)).toEqual(['Sun, 8 Nov 2026', '3:00 PM IST']);
    expect(sent[1].params?.[1]).toBe('starting in 1 hour');
  });

  it('Sunday before 12 PM → same-day 3 PM webinar', async () => {
    expect(await firstFour('2026-11-08 11:00', '2026-11-09 08:00')).toEqual([
      'Sun 08 11:00 sg_registration_confirmed',
      'Sun 08 14:00 sg_webinar_session_reminder',
      'Mon 09 07:00 sg_webinar_followup',
    ]);
  });

  it('Sunday from 12 PM → Monday’s 8 PM webinar with weekday timings', async () => {
    expect(await firstFour('2026-11-08 12:00', '2026-11-10 08:00')).toEqual([
      'Sun 08 12:00 sg_registration_confirmed',
      'Mon 09 19:00 sg_webinar_session_reminder',
      'Tue 10 07:00 sg_webinar_followup',
    ]);
    expect(sent[0].params?.slice(1, 3)).toEqual(['Mon, 9 Nov 2026', '8:00 PM IST']);
  });

  it('tags webinar_registered', async () => {
    await register('2026-11-02 10:00');
    expect(hasTag('webinar_registered')).toBe(true);
  });
});

// ============================================================
// No response → one re-invite → nurture stage by drop-off point
// ============================================================
describe('no response → re-invite → Stage A/B/C at 11 AM every 2nd day → CLOSED-LOST on day 15', () => {
  const NURTURE_DATES_FROM_FRI_06 = ['Fri 06', 'Sun 08', 'Tue 10', 'Thu 12', 'Sat 14', 'Mon 16', 'Wed 18', 'Fri 20'];

  it('never replied → Stage A is one Utility check-in (no marketing), then closed_lost', async () => {
    await register('2026-11-02 10:00');
    await runUntil('2026-11-25 00:00');
    expect(log()).toEqual([
      'Mon 02 10:00 sg_registration_confirmed',
      'Mon 02 19:00 sg_webinar_session_reminder',
      'Tue 03 07:00 sg_webinar_followup',
      // No reply at all → one more Utility check-in, 72h+ after the first (next 11 AM); no marketing.
      'Fri 06 11:00 sg_webinar_followup',
    ]);
    expect(templates('sg_webinar_session_rebooked')).toHaveLength(0);
    expect(templates('sg_nurture_prewebinar')).toHaveLength(0);
    expect(templates('sg_webinar_followup')[1].params).toEqual(templates('sg_webinar_followup')[0].params);
    expect(hasTag('closed_lost')).toBe(true);
    expect(run()).toMatchObject({ status: 'completed', current_node_id: 'end' });
    const lost = tables.journey_events.filter((e) => e.node_id === 'tag_lost' && e.event === 'entered');
    expect(lost).toHaveLength(1);
    // Closed-lost the day after the Stage A check-in.
    expect(label(new Date(String(run().completed_at)))).toBe('Sat 07 11:00');
  });

  it('Stage A check-in answered "Couldn’t attend" → the next session, as requested', async () => {
    await register('2026-11-02 10:00');
    await runUntil('2026-11-05 12:00');
    await tap('Couldn’t attend');
    expect(templates('sg_webinar_session_rebooked')).toHaveLength(1);
    expect(hasTag('closed_lost')).toBe(false);
  });

  it('replied once, then went quiet → NO automatic re-invite (only on request), straight to their follow-ups', async () => {
    await register('2026-11-02 10:00');
    await reply('ok', '2026-11-02 10:05');
    await runUntil('2026-11-25 00:00');
    expect(templates('sg_webinar_reinvite')).toHaveLength(0);
    expect(templates('sg_webinar_session_rebooked')).toHaveLength(0);
  });

  it('the next session is sent only when the lead asks ("I missed it")', async () => {
    await register('2026-11-02 10:00');
    await tap('I missed it', '2026-11-03 09:00');
    expect(log().at(-1)).toBe('Tue 03 09:00 sg_webinar_session_rebooked');
  });

  it('replied to Msg 1 but never answered the check-in → Stage B (sg_registration_status)', async () => {
    await register('2026-11-02 10:00');
    await reply('ok thanks', '2026-11-02 10:05');
    expect(run().status).toBe('waiting'); // a reply during a timer wait doesn't change the flow
    await runUntil('2026-11-25 00:00');
    // No automatic re-invite. 3 follow-ups, at least 72h after the check-in and
    // after each other (Meta quality): Tue 07:00 check-in → Fri, Mon, Thu.
    expect(log().slice(3)).toEqual(['Fri 06', 'Mon 09', 'Thu 12'].map((d) => `${d} 11:00 sg_registration_status`));
    expect(templates('sg_nurture_prewebinar')).toHaveLength(0);
    expect(hasTag('closed_lost')).toBe(true);
  });

  describe('Utility follow-up buttons (sg_registration_status / sg_payment_pending)', () => {
    const stageB = async () => {
      await register('2026-11-02 10:00');
      await reply('ok thanks', '2026-11-02 10:05');
      await runUntil('2026-11-06 12:00');
      expect(log().at(-1)).toBe('Fri 06 11:00 sg_registration_status');
    };
    const stageD = async () => {
      await register('2026-11-02 10:00');
      await reply('Ready to Join', '2026-11-03 20:59');
      await runUntil('2026-11-06 12:00');
      expect(templates('sg_payment_pending')).toHaveLength(1);
    };
    const followUps = () => templates('sg_registration_status').length + templates('sg_payment_pending').length;

    it('the registration message carries the name and the webinar date', async () => {
      await stageB();
      const params = templates('sg_registration_status')[0].params!;
      expect(params[0]).toBe('Asha');
      expect(params[1]).toMatch(/2 Nov/);
    });

    it('"Couldn\'t attend" → booked on the next session', async () => {
      await stageB();
      await reply("Couldn't attend", '2026-11-06 12:30');
      expect(log().at(-1)).toContain('sg_webinar_session_rebooked');
    });

    it('"Request a callback" on the registration message → callback request', async () => {
      await stageB();
      await reply('Request a callback', '2026-11-06 12:30');
      expect(hasTag('callback_requested')).toBe(true);
    });

    it('"Request a callback" on the payment message → callback request', async () => {
      await stageD();
      await reply('Request a callback', '2026-11-06 12:30');
      expect(hasTag('callback_requested')).toBe(true);
    });

    it('"Stop messages" → the journey ends and nothing more is sent', async () => {
      await stageB();
      const before = sent.length;
      await reply('Stop messages', '2026-11-06 12:30');
      expect(run().status).toBe('exited');
      await runUntil('2026-11-25 00:00');
      expect(sent.length).toBe(before);
    });

    it('"Complete payment" → the payment link at once', async () => {
      await stageD();
      await reply('Complete payment', '2026-11-06 12:30');
      expect(sent.at(-1)!.text).toContain(LINKS.pay);
    });

    it('"Not proceeding" → closed, no more follow-ups', async () => {
      await stageD();
      const before = followUps();
      await reply('Not proceeding', '2026-11-06 12:30');
      expect(hasTag('manually_closed')).toBe(true);
      await runUntil('2026-11-25 00:00');
      expect(followUps()).toBe(before);
    });
  });

  it('chose 3 (attend again), then went quiet → next session, then Stage C (sg_registration_status)', async () => {
    await register('2026-11-02 10:00');
    await reply('3', '2026-11-03 09:00'); // 3 I missed it (new check-in text)
    expect(log().at(-1)).toBe('Tue 03 09:00 sg_webinar_session_rebooked');
    expect(templates('sg_webinar_session_rebooked')[0].params?.slice(1, 3)).toEqual(['Tue, 3 Nov 2026', '8:00 PM IST']);
    await runUntil('2026-11-30 00:00');
    expect(log(3)).toEqual([
      'Tue 03 09:00 sg_webinar_session_rebooked',
      'Tue 03 19:00 sg_webinar_session_reminder',
      'Wed 04 07:00 sg_webinar_followup',
      // No answer → no automatic re-invite; their follow-ups (Stage C), 72h+ after the check-in.
      ...['Sat 07', 'Tue 10', 'Fri 13'].map((d) => `${d} 11:00 sg_registration_status`),
    ]);
    expect(hasTag('closed_lost')).toBe(true);
  });

  it('“Couldn’t attend” button works like 3', async () => {
    await register('2026-11-02 10:00');
    await reply('Couldn’t attend', '2026-11-03 09:00');
    expect(log().at(-1)).toBe('Tue 03 09:00 sg_webinar_session_rebooked');
  });

  it('a typed message that is not a menu choice goes to the AI; the menu keeps waiting', async () => {
    await register('2026-11-02 10:00');
    await runUntil('2026-11-03 09:00');
    const before = sent.length;
    for (const text of ['hmm', 'I joined yesterday’s webinar but that was without sound', 'Ok']) {
      expect(await dispatchJourneyInbound(db(), { accountId: 'acct', contactId: 'c1', text }, deps)).toBe(false);
    }
    expect(sent.length).toBe(before); // no payment link, no FAQ menu — the AI answers these
    expect(run()).toMatchObject({ status: 'waiting', current_node_id: 'reply_checkin' });
    // A real menu choice still works afterwards.
    await reply('3'); // 3 I missed it (new check-in text)
    expect(log().at(-1)).toBe('Tue 03 09:00 sg_webinar_session_rebooked');
  });

  it('short menu replies and button taps still work (“join”, “call me”, “3 and 4”)', async () => {
    const { isMenuChoice } = await import('./engine');
    const g = buildJourney(TAG_IDS, 'owner');
    const wait = g.nodes.find((n) => n.id === 'reply_menu')!;
    for (const t of ['1', '3 and 4', 'join', 'Ready to Join', 'call me', 'Couldn’t attend']) expect(isMenuChoice(g, wait, t)).toBe(true);
    for (const t of ['hmm', 'Ok', 'I joined yesterday’s webinar but that was without sound', 'what is the fee?']) expect(isMenuChoice(g, wait, t)).toBe(false);
  });

  it('every nurture send is at 11 AM IST: Stage A 4 days apart, Stage B 3 days apart', async () => {
    await register('2026-11-02 10:00');
    await runUntil('2026-11-25 00:00');
    const n = templates('sg_nurture_prewebinar');
    for (const s of n) expect(label(s.at).slice(-5)).toBe(`${NURTURE_HOUR}:00`);
    for (let i = 1; i < n.length; i++) expect(Math.round((n[i].at.getTime() - n[i - 1].at.getTime()) / H)).toBe(96);
    await register('2026-11-02 10:00', 'c2');
    await reply('ok', '2026-11-02 10:05', 'c2');
    await runUntil('2026-11-25 00:00');
    const b = templates('sg_registration_status');
    expect(b).toHaveLength(3);
    for (let i = 1; i < b.length; i++) expect(Math.round((b[i].at.getTime() - b[i - 1].at.getTime()) / H)).toBe(72);
  });

  it('Meta quality: the last 2 marketing messages were never read → no 3rd, closed early', async () => {
    leadReads = false;
    await register('2026-11-02 10:00');
    await reply('ok', '2026-11-02 10:05');
    await runUntil('2026-11-25 00:00');
    expect(log().slice(3)).toEqual(['Fri 06', 'Mon 09'].map((d) => `${d} 11:00 sg_registration_status`));
    expect(hasTag('closed_lost')).toBe(true);
    expect(run().status).toBe('completed');
  });

  it('Meta quality: refused by Meta twice (131049) → stop, closed early', async () => {
    metaRule = (name) => (name === 'sg_registration_status' ? new Error('(#131049) Meta refused the message') : null);
    await register('2026-11-02 10:00');
    await reply('ok', '2026-11-02 10:05');
    await runUntil('2026-11-25 00:00');
    expect((tables.journey_messages ?? []).filter((m) => m.template_name === 'sg_registration_status' && m.status === 'failed')).toHaveLength(2);
    expect(templates('sg_registration_status')).toHaveLength(0);
    expect(hasTag('closed_lost')).toBe(true);
  });

  it('Meta quality: at least 72h between follow-ups — a nurture day too soon after another follow-up is skipped', async () => {
    await register('2026-11-02 10:00');
    await reply('ok', '2026-11-02 10:05');
    await runUntil('2026-11-03 12:00');
    // Some other marketing template reached the lead yesterday-ish (e.g. a payment link).
    tables.journey_messages.push({
      id: 'jm-x', account_id: 'acct', contact_id: 'c1', kind: 'template', template_name: 'sg_nurture_payment',
      status: 'read', created_at: ist('2026-11-03 13:00').toISOString(),
    });
    await runUntil('2026-11-25 00:00');
    const b = templates('sg_registration_status');
    // Wed 04 – Fri 06 11:00 are within 72h of Tue 13:00 → skipped; Sat 07 is the first send.
    expect(label(b[0].at)).toBe('Sat 07 11:00');
    for (const s of b) expect((s.at.getTime() - ist('2026-11-03 13:00').getTime()) / H).toBeGreaterThanOrEqual(72);
  });
});

// ============================================================
// Conversion menu
// ============================================================
describe('conversion menu', () => {
  const videos = () => sent.filter((m) => m.kind === 'media');
  const videoNames = () => videos().map((m) => TESTIMONIAL_VIDEOS.find((v) => m.text!.includes(v.url))!.name);

  it('"Want to see testimonials" → 3 of the 4 smallest videos, then "Want to see more?"', async () => {
    await register('2026-11-02 10:00');
    await tap('Want to see testimonials', '2026-11-03 08:00');
    await settle(); // "Want to see more?" waits 1 min so the videos land first
    const smallest = TESTIMONIAL_VIDEOS.filter((v) => !/part 2/i.test(v.name)).slice(0, 4).map((v) => v.name);
    expect(videoNames()).toHaveLength(3);
    expect(videoNames().every((n) => smallest.includes(n))).toBe(true);
    expect(videos()[0].text).toMatch(/^⭐ /); // the member's name as caption
    expect(sent.at(-1)!.text).toContain('Want to see more success stories?');
    expect(sent.at(-1)!.text).toContain('[Yes, show more | Ready to Join | Talk to my team]');
    expect(sent.at(-1)!.text).toContain('Results may vary');
  });

  it('"Yes, show more" → one new video at a time, smallest first, part 1 before part 2, never a repeat; then "That\'s all"', async () => {
    await register('2026-11-02 10:00');
    await tap('Want to see testimonials', '2026-11-03 08:00');
    await settle();
    for (let i = 0; i < TESTIMONIAL_VIDEOS.length - 3; i++) {
      const before = videos().length;
      const label = /\[(Yes, show more|Show next video) \|/.exec(sent.at(-1)!.text!)![1]; // the button on the latest message
      await tap(label);
      await settle();
      expect(videos().length).toBe(before + 1);
    }
    const names = videoNames();
    expect(new Set(names).size).toBe(TESTIMONIAL_VIDEOS.length);
    expect(names.indexOf('Pawan Yadhav (part 1)')).toBeLessThan(names.indexOf('Pawan Yadhav (part 2)'));
    const mb = (n: string) => TESTIMONIAL_VIDEOS.find((v) => v.name === n)!.mb;
    const later = names.slice(3).filter((n) => !/Pawan/.test(n));
    expect(later).toEqual([...later].sort((x, y) => mb(x) - mb(y)));
    expect(sent.at(-1)!.text).toContain("That's all our stories for now");
    const count = videos().length;
    await tap('Show next video'); // nothing left: no repeat
    await tap('Yes, show more');
    expect(videos().length).toBe(count);
    await tap('Ready to Join');
    expect(sent.at(-1)!.text).toContain(LINKS.pay);
  });

  it('the same "more" button tapped twice within a minute → only one extra video', async () => {
    await register('2026-11-02 10:00');
    await tap('Want to see testimonials', '2026-11-03 08:00');
    await tap('Yes, show more', '2026-11-03 08:01');
    await tap('Yes, show more', '2026-11-03 08:01');
    expect(videos()).toHaveLength(4);
  });

  it('different leads get the first 3 in a different order', async () => {
    await register('2026-11-02 10:00', 'c1');
    await tap('Want to see testimonials', '2026-11-03 08:00', 'c1');
    const a = videoNames().join();
    sent = [];
    await register('2026-11-02 10:00', 'c2');
    await tap('Want to see testimonials', '2026-11-03 08:00', 'c2');
    const firsts = new Set([a, videoNames().join()]);
    expect(firsts.size).toBe(2); // seeded per lead, so the order differs
    expect(videoNames()).toHaveLength(3);
  });

  it('2 / testimonials → videos → one free reminder inside 24h → 48h → Stage C', async () => {
    await register('2026-11-02 10:00');
    await reply('I attended', '2026-11-03 08:00');
    await reply('2'); // See testimonials
    expect(videos()).toHaveLength(3);
    await runUntil('2026-11-25 00:00');
    expect(log(4).filter((l) => !l.includes('media'))).toEqual([
      'Tue 03 08:01 text:Want to see more success stories? 😊', // 1 min after the videos
      'Tue 03 20:30 text:Hi Asha,', // 20h later is 4 AM → the evening before
      ...['Fri 06', 'Mon 09', 'Thu 12'].map((d) => `${d} 11:00 sg_registration_status`),
    ]);
    expect(templates('sg_payment_pending')).toHaveLength(0); // no Marketing template
  });

  const isReminder = (m: { text?: string }) => Boolean(m.text?.includes('Now it’s your turn'));

  it('the testimonial reminder always goes out once, in daytime, inside the 24h window — whenever they ask', async () => {
    for (let hour = 0; hour < 24; hour++) {
      for (const k of ['journey_enrollments', 'journey_events', 'journey_messages', 'messages', 'contact_tags']) tables[k] = [];
      sent = [];
      await register('2026-11-02 10:00');
      await runUntil(new Date(ist('2026-11-03 07:00').getTime() + (hour + 0.5) * H));
      await tap('Want to see testimonials');
      const askedAt = clock.getTime();
      await runUntil(new Date(askedAt + 30 * H));
      const got = sent.filter(isReminder);
      const when = `asked ${label(new Date(askedAt))} → ${got.map((m) => label(m.at))}`;
      expect(got, when).toHaveLength(1);
      expect(istHour(got[0].at), when).toBeGreaterThanOrEqual(DAY_START_HOUR);
      expect(istHour(got[0].at), when).toBeLessThan(DAY_END_HOUR);
      expect(got[0].at.getTime() - askedAt, when).toBeGreaterThanOrEqual(10 * H);
      expect(got[0].at.getTime() - askedAt, when).toBeLessThan(23.6 * H); // 23.5h + the tick
    }
  }, 120_000);

  it('reminder buttons: “Ready to Join” → payment link; “Talk to my team” → callback', async () => {
    await register('2026-11-02 10:00');
    await tap('Want to see testimonials', '2026-11-03 14:00');
    await runUntil('2026-11-04 10:30');
    expect(sent.filter(isReminder)).toHaveLength(1);
    expect(sent.at(-1)!.text).toContain('[Ready to Join | Talk to my team]');
    await tap('Ready to Join', '2026-11-04 10:40');
    expect(sent.at(-1)!.text).toContain(LINKS.pay);

    await register('2026-11-02 10:00', 'c2');
    await tap('Want to see testimonials', '2026-11-04 14:00', 'c2');
    await runUntil('2026-11-05 10:30');
    await tap('Talk to my team', '2026-11-05 10:40', 'c2');
    expect(hasTag('callback_requested', 'c2')).toBe(true);
  });

  it('window already closed → no reminder, the follow-ups go on', async () => {
    await register('2026-11-02 10:00');
    await tap('Want to see testimonials', '2026-11-03 14:00');
    tables.conversations[0].last_customer_message_at = ist('2026-11-03 02:00').toISOString();
    await runUntil('2026-11-06 12:00');
    expect(sent.filter(isReminder)).toHaveLength(0);
    expect(log().at(-1)).toBe('Fri 06 11:00 sg_registration_status'); // 72h+ after the Tue 07:00 check-in
    expect(run().status).toBe('waiting');
  });

  it('T5 “Request Callback” → handoff', async () => {
    await register('2026-11-02 10:00');
    await tap('Want to see testimonials', '2026-11-03 08:00');
    await tap('Request Callback', '2026-11-04 10:00');
    expect(hasTag('callback_requested')).toBe(true);
    expect(run()).toMatchObject({ status: 'waiting', current_node_id: expect.stringMatching(/^[cd]_wait$/) }); // still nurtured
  });

  it('4 / Request a callback → callback_requested tag, chat left unassigned (AI keeps answering), confirmation, nurture goes on', async () => {
    await register('2026-11-02 10:00');
    await reply('Request a callback', '2026-11-03 08:00');
    expect(hasTag('callback_requested')).toBe(true);
    expect(tables.conversations.find((c) => c.id === 'conv1')!.assigned_agent_id ?? null).toBeNull();
    expect(sent.at(-1)!.text).toBe('Thank you, Asha! 🙏 My team will call you shortly.');
    expect(run()).toMatchObject({ status: 'waiting', current_node_id: expect.stringMatching(/^[cd]_wait$/) }); // still nurtured
    const count = sent.length;
    await runUntil('2026-11-30 00:00');
    // The journey ends only on paid / closed / 15 days — after a callback request the lead is still nurtured.
    expect(sent.slice(count).map((m) => m.name)).toEqual(Array(3).fill('sg_registration_status'));
    expect(hasTag('closed_lost')).toBe(true);
  });

  it('typed “CALLBACK” also hands off', async () => {
    await register('2026-11-02 10:00');
    await reply('CALLBACK', '2026-11-03 08:00');
    expect(hasTag('callback_requested')).toBe(true);
  });
});

// ============================================================
// Payment link → daytime nudges inside the 24h window → Stage D
// ============================================================
describe('payment link → nudges → Stage D', () => {
  // 72h+ after the Tue 07:00 check-in, then every 3rd day.
  const D_DATES = ['Fri 06', 'Mon 09', 'Thu 12'];
  const NUDGE = 'Hi Asha 😊 Just checking — have you completed your *Revibe program* enrollment?';
  const isNudge = (s: { kind: string; text?: string }) => s.kind === 'text' && /Just checking/.test(s.text!);

  it('“Ready to Join” at 8:59 PM → link at once; one “have you paid?” nudge 16h later (12:59 PM); Stage D at 11 AM; lost day 15', async () => {
    await register('2026-11-02 10:00');
    await reply('Ready to Join', '2026-11-03 20:59');
    expect(log().at(-1)).toBe('Tue 03 20:59 text:Great decision, Asha! 🎉');
    expect(sent.at(-1)!.text).toContain(LINKS.pay);
    expect(hasTag('payment_link_sent')).toBe(true);
    await runUntil('2026-11-25 00:00');
    expect(log(4)).toEqual([
      `Wed 04 12:59 text:${NUDGE}`,
      ...D_DATES.map((d) => `${d} 11:00 sg_payment_pending`),
    ]);
    expect(sent.find(isNudge)!.text).toContain("[Yes, I've paid | Send payment link | I have a question]");
    expect(sent.find(isNudge)!.text).toContain('not the webinar');
    expect(sent.find(isNudge)!.text).not.toContain(LINKS.pay); // no link in the nudge
    expect(templates('sg_payment_pending')[0].params).toEqual(['Asha']); // no link in the nurture
    expect(hasTag('closed_lost')).toBe(true);
  });

  it('“1” at 3 AM → the nudge at 7 PM (16h later); Stage D 72h+ after the check-in', async () => {
    await register('2026-11-02 10:00');
    await reply('I attended', '2026-11-04 03:00'); // within the 24h after the 7 AM check-in
    await reply('1'); // Ready to Join
    await runUntil('2026-11-07 00:00');
    expect(log(4)).toEqual([
      'Wed 04 03:00 text:Great decision, Asha! 🎉',
      `Wed 04 19:00 text:${NUDGE}`,
      'Fri 06 11:00 sg_payment_pending',
    ]);
    expect(run().status).toBe('waiting');
  });

  it('“1” at 10 AM → the nudge would be at 2 AM → held to 9 AM (still inside the window)', async () => {
    await register('2026-11-02 10:00');
    await reply('I attended', '2026-11-03 10:00');
    await reply('1'); // Ready to Join
    await runUntil('2026-11-07 00:00');
    expect(log(5)).toEqual([
      `Wed 04 09:00 text:${NUDGE}`,
      'Fri 06 11:00 sg_payment_pending',
    ]);
  });

  it('the nudge never goes out at night or after the 24h window, whenever the lead taps Join', async () => {
    let total = 0;
    for (let hour = 0; hour < 24; hour++) {
      tables.journey_enrollments = [];
      tables.journey_events = [];
      tables.journey_messages = [];
      tables.messages = [];
      tables.contact_tags = [];
      sent = [];
      await register('2026-11-02 10:00');
      const at = new Date(ist('2026-11-03 07:00').getTime() + (hour + 0.5) * H); // 07:30 Tue … 06:30 Wed
      await runUntil(at);
      await reply('I attended');
      await reply('1'); // Ready to Join
      const linkAt = clock.getTime();
      await runUntil(new Date(linkAt + 4 * 24 * H)); // Stage D waits 72h+ after the check-in
      const nudges = sent.filter(isNudge);
      expect(nudges.length, `join at ${label(new Date(linkAt))}`).toBeLessThanOrEqual(1);
      total += nudges.length;
      for (const s of nudges) {
        expect(istHour(s.at), label(s.at)).toBeGreaterThanOrEqual(DAY_START_HOUR);
        expect(istHour(s.at), label(s.at)).toBeLessThan(DAY_END_HOUR);
        expect(s.at.getTime() - linkAt, label(s.at)).toBeLessThan(24 * H);
      }
      expect(run().status).toBe('waiting'); // never failed; parked in Stage D
      expect(templates('sg_payment_pending').length).toBeGreaterThanOrEqual(1);
    }
    expect(total).toBeGreaterThanOrEqual(12); // most join times get the nudge
  }, 120_000);

  it('24h window found closed before a nudge → nudge skipped, run continues to Stage D (never fails)', async () => {
    await register('2026-11-02 10:00');
    await reply('I attended', '2026-11-03 10:00');
    await reply('1'); // Ready to Join
    // The window is older than we planned for (e.g. clock skew): last message 23h ago.
    tables.conversations[0].last_customer_message_at = new Date(clock.getTime() - 23 * H).toISOString();
    await runUntil('2026-11-07 00:00');
    expect(sent.filter(isNudge)).toHaveLength(0);
    expect(log().at(-1)).toBe('Fri 06 11:00 sg_payment_pending');
    expect(run().status).toBe('waiting');
  });

  const toNudge = async () => {
    await register('2026-11-02 10:00');
    await reply('I attended', '2026-11-03 10:00');
    await reply('1'); // Ready to Join → link; nudge at Wed 09:00
    await runUntil('2026-11-04 09:30');
    expect(sent.filter(isNudge)).toHaveLength(1);
  };

  it('nudge “Yes, I\'ve paid” → screenshot request + caller verifies (callback request); no Stage D sales messages', async () => {
    await toNudge();
    await tap("Yes, I've paid", '2026-11-04 09:40');
    expect(sent.at(-1)!.text).toContain('Please share your payment screenshot here');
    expect(hasTag('callback_requested')).toBe(true);
    const count = sent.length;
    await runUntil('2026-11-25 00:00');
    expect(templates('sg_payment_pending')).toHaveLength(0);
    expect(sent.length).toBe(count);
  });

  it('nudge “Send payment link” → the link again; “I have a question” → FAQ', async () => {
    await toNudge();
    await tap('Send payment link', '2026-11-04 09:40');
    expect(sent.at(-1)!.text).toContain(LINKS.pay);
    tables.journey_enrollments = [];
    sent = [];
    await toNudge();
    await tap('I have a question', '2026-11-04 09:40');
    expect(sent.at(-1)!.text).not.toContain(LINKS.pay);
    expect(sent.at(-1)!.text).toMatch(/1/);
  });

  it('no answer to the nudge → Stage D at 11 AM after the window', async () => {
    await toNudge();
    await runUntil('2026-11-07 00:00');
    expect(log().at(-1)).toBe('Fri 06 11:00 sg_payment_pending');
  });

  it('caller management on → the nudge is still sent (no link inside, so the one-link rule does not block it)', async () => {
    features.off.delete('caller_management');
    await toNudge();
    expect(sent.filter((m) => m.text?.includes(LINKS.pay))).toHaveLength(1); // the link itself, once
    await tap('Send payment link', '2026-11-04 09:40');
    expect(sent.filter((m) => m.text?.includes(LINKS.pay))).toHaveLength(2); // asked for → sent again
  });

  it('Stage D “Complete Payment” → link again; “I Have a Question” → top-5 FAQ, a number → its answer, 6 → callback', async () => {
    await register('2026-11-02 10:00');
    await reply('I attended', '2026-11-03 10:00');
    await reply('1'); // Ready to Join
    await tap('Complete Payment', '2026-11-04 12:00');
    expect(sent.at(-1)!.text).toContain('Great decision');
    await tap('I Have a Question', '2026-11-04 13:00');
    expect(sent.at(-1)!.text).toContain('Here are the questions people ask us most');
    await reply('3');
    expect(sent.at(-1)!.text).toContain('we do not promise a number');
    await reply('6');
    expect(hasTag('callback_requested')).toBe(true);
    expect(run()).toMatchObject({ status: 'waiting', current_node_id: expect.stringMatching(/^[cd]_wait$/) }); // still nurtured
  });

  it('Stage D “Not Proceeding” → manually_closed, goodbye, nothing more', async () => {
    await register('2026-11-02 10:00');
    await reply('I attended', '2026-11-03 10:00');
    await reply('1'); // Ready to Join
    await reply('Not Proceeding', '2026-11-04 12:00');
    expect(hasTag('manually_closed')).toBe(true);
    expect(sent.at(-1)!.text).toContain("I won't send further messages");
    const count = sent.length;
    await runUntil('2026-11-30 00:00');
    expect(sent.length).toBe(count);
  });

  it('Stage D testimonial “Ready to Join” → link; “Request Callback” → priority callback', async () => {
    await register('2026-11-02 10:00');
    await reply('I attended', '2026-11-03 10:00');
    await reply('1'); // Ready to Join
    await runUntil('2026-11-06 12:00');
    expect(log().at(-1)).toBe('Fri 06 11:00 sg_payment_pending');
    await reply('Ready to Join', '2026-11-06 12:00');
    expect(sent.at(-1)!.text).toContain('Great decision');
    expect(sent.at(-1)!.text).toContain(LINKS.pay);
  });

  it('payment received (paid tag) during Stage D → run stops, no more messages (CLOSED-WON)', async () => {
    await register('2026-11-02 10:00');
    await reply('I attended', '2026-11-03 10:00');
    await reply('1'); // Ready to Join
    await runUntil('2026-11-04 12:00');
    addTag('c1', TAG_IDS.paid);
    const count = sent.length;
    await runUntil('2026-11-30 00:00');
    expect(sent.length).toBe(count);
    expect(run()).toMatchObject({ status: 'completed', last_error: null }); // paid = finished the journey
  });
});

// ============================================================
// Global overrides
// ============================================================
describe('STOP / kill switch', () => {
  it('STOP during nurture → opted out at once, nothing more', async () => {
    await register('2026-11-02 10:00');
    await runUntil('2026-11-05 12:00');
    await reply('STOP');
    expect(run()).toMatchObject({ status: 'exited', last_error: 'Contact opted out (STOP)' });
    const count = sent.length;
    await runUntil('2026-11-30 00:00');
    expect(sent.length).toBe(count);
  });

  it('STOP before the reminder (while no reply is awaited) → the reminder is never sent', async () => {
    await register('2026-11-02 10:00');
    await reply('stop', '2026-11-02 11:00');
    await runUntil('2026-11-30 00:00');
    expect(log()).toEqual(['Mon 02 10:00 sg_registration_confirmed']);
    expect(run().status).toBe('exited');
  });

  it('payment screenshot (payment_screenshot tag) mid-journey → stops, nothing more', async () => {
    await register('2026-11-02 10:00');
    await runUntil('2026-11-02 15:00'); // after Msg 1, waiting for the reminder
    addTag('c1', TAG_IDS.payment_screenshot);
    const count = sent.length;
    await runUntil('2026-11-30 00:00');
    expect(sent.length).toBe(count); // no reminder, check-in or follow-ups
    expect(run().status).toBe('exited');
  });

  it('manually_closed (kill switch) mid-nurture → stops', async () => {
    await register('2026-11-02 10:00');
    await runUntil('2026-11-05 00:00'); // between the two Stage A follow-ups
    addTag('c1', TAG_IDS.manually_closed);
    const count = sent.length;
    await runUntil('2026-11-30 00:00');
    expect(sent.length).toBe(count);
    expect(run().status).toBe('exited');
  });

  it('a nurture reply re-opens the menu (“I’m Ready to Join” → payment link)', async () => {
    await register('2026-11-02 10:00');
    await tap("I'm Ready to Join", '2026-11-06 12:00');
    expect(sent.at(-1)!.text).toContain('Great decision');
  });
});

// ============================================================
// Meta refusing messages
// ============================================================
describe('Meta delivery failures never stop the nurture', () => {
  const metaError = (code: number) => new Error(`(#${code}) Meta refused the message`);

  it('131049 (marketing limit) → no retry, the next follow-up still goes out', async () => {
    metaRule = (name, at) =>
      name === 'sg_registration_status' && label(at).startsWith('Mon 09') ? metaError(131049) : null;
    await register('2026-11-02 10:00');
    await reply('ok', '2026-11-02 10:05'); // → Stage B (marketing)
    await runUntil('2026-11-12 12:00');
    const tries = (tables.journey_messages ?? []).filter((m) => m.template_name === 'sg_registration_status');
    // Refused at 11:00 → no retry (Meta spam fix); the run moves on.
    expect(tries.map((m) => `${label(new Date(String(m.created_at)))} ${m.kind}:${m.status}`)).toEqual([
      'Fri 06 11:00 template:read',
      'Mon 09 11:00 template:failed',
      'Thu 12 11:00 template:sent',
    ]);
    expect(run().status).toBe('waiting');
  });

  it('131049 is not retried later that day', async () => {
    let first = true;
    metaRule = (name) => {
      if (name === 'sg_registration_status' && first) {
        first = false;
        return metaError(131049);
      }
      return null;
    };
    await register('2026-11-02 10:00');
    await reply('ok', '2026-11-02 10:05');
    await runUntil('2026-11-07 00:00');
    // Refused Fri 06 11:00 → nothing more that day (next send is days later).
    expect(log().filter((l) => l.includes('sg_registration_status'))).toEqual([]);
    expect((tables.journey_messages ?? []).filter((m) => m.template_name === 'sg_registration_status')).toHaveLength(1);
  });

  it('template missing / not approved (132001) on every send → no retries, both attempted, still closed-lost', async () => {
    metaRule = (name) => (name === 'sg_registration_status' ? metaError(132001) : null);
    await register('2026-11-02 10:00');
    await reply('ok', '2026-11-02 10:05'); // → Stage B
    await runUntil('2026-11-25 00:00');
    const attempts = (tables.journey_messages ?? []).filter((m) => m.template_name === 'sg_registration_status');
    // Two refused in a row → the engagement rule closes the lead.
    expect(attempts).toHaveLength(2);
    expect(attempts.every((m) => m.kind === 'template' && m.status === 'failed' && !m.next_retry_at)).toBe(true);
    expect(hasTag('closed_lost')).toBe(true);
    expect(run().status).toBe('completed');
  });

  it('a failed nurture is sent as text when the lead writes in that day (24h window open)', async () => {
    metaRule = (name, at) => (name === 'sg_registration_status' && label(at).startsWith('Fri 06') ? metaError(131049) : null);
    await register('2026-11-02 10:00');
    await reply('ok', '2026-11-02 10:05'); // → Stage B
    await runUntil('2026-11-06 16:00'); // refused at 11:00, not retried
    await reply('hello', '2026-11-06 18:00');
    const fallback = (tables.journey_messages ?? []).filter((m) => m.kind === 'fallback');
    expect(fallback).toHaveLength(1);
    expect(sent.at(-1)).toMatchObject({ kind: 'text', text: 'Hi Asha, still thinking?' });
  });

  it('Meta refusing the check-in or reminders does not stop the run either', async () => {
    metaRule = (name) => (name === 'sg_webinar_session_reminder' || name === 'sg_webinar_followup' ? metaError(131026) : null);
    await register('2026-11-02 10:00');
    await runUntil('2026-11-25 00:00');
    // Check-in at 7 AM + the Stage A check-in: both attempted, refused, run still closes normally.
    expect((tables.journey_messages ?? []).filter((m) => m.template_name === 'sg_webinar_followup')).toHaveLength(2);
    expect(hasTag('closed_lost')).toBe(true);
  });
});

// ============================================================
// Runs already in progress when this version ships
// ============================================================
describe('runs from before this version', () => {
  const oldContext = (extra: Row = {}) => ({
    trigger: 'contact_created',
    trigger_data: { type: 'contact_created' },
    vars: { webinar_link: LINKS.webinar, payment_link: LINKS.pay, faq_text: 'FAQ', testimonials_text: 'T', auto_reinvite: 'yes' },
    nodes: { nurture_days: [1, 2, 3, 4, 5, 6, 7, 8] },
    ...extra,
  });

  it('parked on an old nurture wait past the new 3-send cap → no more sends, closed-lost at the next 11 AM', async () => {
    clock = ist('2026-11-10 07:30');
    tables.journey_enrollments.push({
      id: 'old-1', journey_id: 'j1', account_id: 'acct', contact_id: 'c1', status: 'waiting', wait_kind: 'reply',
      current_node_id: 'd_wait', steps_taken: 40, entered_at: ist('2026-11-01 10:00').toISOString(),
      // Old run: 3 Stage D messages sent at 7 AM, next due Wed 7 AM.
      next_run_at: realignedNurtureTime(ist('2026-11-11 07:00').toISOString()),
      context: oldContext({ loops: { loop_d: { items: [1, 2, 3, 4, 5, 6, 7, 8], index: 3 } }, loop_stack: ['loop_d'] }),
    });
    expect(label(new Date(String(tables.journey_enrollments[0].next_run_at)))).toBe('Wed 11 11:00');
    await runUntil('2026-11-30 00:00');
    expect(log()).toEqual([]);
    expect(hasTag('closed_lost')).toBe(true);
    expect(run().status).toBe('completed');
  });

  const parkOld = (node: string, linkAt: string, nextRunAt: string) => {
    tables.conversations[0].last_customer_message_at = ist(linkAt).toISOString();
    tables.journey_enrollments.push({
      id: 'old-2', journey_id: 'j1', account_id: 'acct', contact_id: 'c1', status: 'waiting', wait_kind: 'reply',
      current_node_id: node, steps_taken: 20, entered_at: ist('2026-11-01 10:00').toISOString(),
      next_run_at: ist(nextRunAt).toISOString(),
      context: oldContext(),
    });
  };

  it('parked waiting for payment nudge 1 (no plan stored) → plans the nudge in daytime', async () => {
    clock = ist('2026-11-10 12:00');
    parkOld('reply_pay', '2026-11-10 10:00', '2026-11-10 16:00'); // link 10:00, old nudge 1 at 16:00
    await runUntil('2026-11-12 00:00');
    expect(log()).toEqual([
      'Wed 11 09:00 text:Hi Asha 😊 Just checking — have you completed your *Revibe program* enrollment?', // 16h after the link = 2 AM → 9 AM
      'Wed 11 11:00 sg_payment_pending',
    ]);
    expect(run().status).toBe('waiting');
  });

  it('parked for nudge 1 due at night → the nudge 16h after the link (2 PM)', async () => {
    clock = ist('2026-11-10 23:00');
    parkOld('reply_pay', '2026-11-10 22:00', '2026-11-11 04:00'); // link 22:00, old nudge 1 at 04:00
    await runUntil('2026-11-12 23:00');
    expect(log()).toEqual([
      'Wed 11 14:00 text:Hi Asha 😊 Just checking — have you completed your *Revibe program* enrollment?',
      'Thu 12 11:00 sg_payment_pending',
    ]);
  });

  it('parked on the removed nudge-2 wait → --rebuild moves it to reply_nudge until the window ends → Stage D', async () => {
    clock = ist('2026-11-10 17:00');
    parkOld('reply_nudge', '2026-11-10 10:00', '2026-11-11 10:00'); // what moveOldNudgeRuns leaves
    await runUntil('2026-11-12 12:00');
    expect(log()).toEqual(['Wed 11 11:00 sg_payment_pending']);
  });

  it('nurture sends are spread over 11:00–12:59: each lead has its own fixed minute', () => {
    const perMin = new Array(120).fill(0);
    for (let i = 0; i < 1000; i++) {
      const m = nurtureOffsetMin(randomUUID()); // contact ids are UUIDs
      expect(m).toBeGreaterThanOrEqual(0);
      expect(m).toBeLessThan(120);
      perMin[m]++;
    }
    expect(perMin.filter(Boolean).length).toBeGreaterThanOrEqual(110); // nearly every minute used
    expect(Math.max(...perMin)).toBeLessThanOrEqual(30); // ~8 per minute on average, no big pile-up
    expect(nurtureOffsetMin('c1')).toBe(118); // the test lead → 12:58 (the code step uses the same hash)
    expect(nurtureOffsetMin('c1')).toBe(nurtureOffsetMin('c1')); // fixed per lead
  });

  it('with the real 2-hour spread the journey sends the test lead\'s nurture at its own minute (12:58), Meta rules unchanged', async () => {
    nurtureSpreadMin = NURTURE_SPREAD_MIN;
    journey(); // rebuild with the spread on
    await register('2026-11-02 10:00');
    await reply('ok', '2026-11-02 10:05'); // → Stage B
    await runUntil('2026-11-25 00:00');
    const b = templates('sg_registration_status');
    expect(b.map((m) => label(m.at))).toEqual(['Fri 06 12:58', 'Mon 09 12:58', 'Thu 12 12:58']);
    expect(hasTag('closed_lost')).toBe(true);
  });

  it('realignedNurtureTime with a lead keeps the day and uses the lead\'s minute', () => {
    expect(label(new Date(realignedNurtureTime(ist('2026-11-11 11:00').toISOString(), 'c1')!))).toBe('Wed 11 12:58');
    expect(label(new Date(realignedNurtureTime(ist('2026-11-11 12:58').toISOString(), 'c1')!))).toBe('Wed 11 12:58'); // already moved → unchanged
  });

  it('realignedNurtureTime moves an old wait to the nearest 11 AM IST', () => {
    const at = (s: string) => label(new Date(realignedNurtureTime(ist(s).toISOString())!));
    expect(at('2026-11-11 07:00')).toBe('Wed 11 11:00');
    expect(at('2026-11-11 22:00')).toBe('Wed 11 11:00');
    expect(at('2026-11-11 23:30')).toBe('Thu 12 11:00');
    expect(at('2026-11-11 11:00')).toBe('Wed 11 11:00');
    expect(realignedNurtureTime('nonsense')).toBeNull();
  });
});

// ============================================================
// Registering again
// ============================================================
describe('registering again', () => {
  const again = (registrationId: string, when: string) =>
    restartJourneysOnReregistration(db(), { accountId: 'acct', contactId: 'c1', registrationId, registeredAt: ist(when).toISOString() }, deps);

  it('a lead who went lost registers again → fresh run, Msg 1 for the new webinar date', async () => {
    await register('2026-11-02 10:00');
    await runUntil('2026-11-25 00:00');
    expect(run().status).toBe('completed');
    clock = ist('2026-11-26 09:30');
    expect(await again('reg-2', '2026-11-26 09:29')).toBe(1);
    expect(log().at(-1)).toBe('Thu 26 09:30 sg_registration_confirmed');
    expect(sent.at(-1)!.params?.slice(1, 3)).toEqual(['Thu, 26 Nov 2026', '8:00 PM IST']);
    expect(run()).toMatchObject({ status: 'waiting', current_node_id: 'wait_msg3' });
    // Re-read by the next sync (it looks back 60 minutes) → not restarted again.
    clock = ist('2026-11-26 09:31');
    expect(await again('reg-2', '2026-11-26 09:29')).toBe(0);
    expect(tables.journey_enrollments).toHaveLength(2);
  });

  it('a customer (paid) registers again 15+ days later → treated as new: funnel tags cleared, fresh run', async () => {
    await register('2026-11-02 10:00');
    addTag('c1', TAG_IDS.paid);
    addTag('c1', TAG_IDS.customer);
    await runUntil('2026-11-03 12:00');
    expect(run().status).toBe('completed'); // paid = finished
    clock = ist('2026-11-18 09:30');
    expect(await again('reg-3', '2026-11-18 09:29')).toBe(1);
    expect(hasTag('paid')).toBe(false);
    expect(hasTag('customer')).toBe(false);
    expect(run()).toMatchObject({ status: 'waiting' });
    expect(log().at(-1)).toBe('Wed 18 09:30 sg_registration_confirmed');
  });

  it('opted out (STOP), then registers again 15+ days later → opt-out cleared, treated as new', async () => {
    await register('2026-11-02 10:00');
    addTag('c1', 'tag-unsub');
    clock = ist('2026-11-20 10:00');
    expect(await again('reg-4', '2026-11-20 09:59')).toBe(1);
    expect(hasTag('unsubscribe')).toBe(false);
    expect(log().at(-1)).toBe('Fri 20 10:00 sg_registration_confirmed');
  });

  it('a customer registers again within 15 days → still a customer, no restart', async () => {
    await register('2026-11-02 10:00');
    addTag('c1', TAG_IDS.paid);
    addTag('c1', TAG_IDS.customer);
    await runUntil('2026-11-03 12:00');
    clock = ist('2026-11-10 09:30');
    expect(await again('reg-3', '2026-11-10 09:29')).toBe(0);
    expect(hasTag('customer')).toBe(true);
  });

  it('registers again mid-journey → old run ended, new one started', async () => {
    await register('2026-11-02 10:00');
    await runUntil('2026-11-05 12:00'); // in Stage A
    expect(await again('reg-2', '2026-11-05 11:59')).toBe(1);
    const [old, fresh] = tables.journey_enrollments;
    expect(old).toMatchObject({ status: 'exited', last_error: 'Registered again — restarted' });
    expect(fresh).toMatchObject({ status: 'waiting' });
    expect(log().at(-1)).toBe('Thu 05 12:00 sg_registration_confirmed');
    expect(sent.at(-1)!.params?.slice(1, 3)).toEqual(['Thu, 5 Nov 2026', '8:00 PM IST']); // Thu before 2 PM → same day 8 PM
  });

  it('the registration that started the run is never treated as a new one', async () => {
    await register('2026-11-02 10:00');
    clock = ist('2026-11-02 10:30');
    expect(await again('reg-2026-11-02 10:00', '2026-11-02 10:00')).toBe(0);
    // An older registration (before this run) is ignored too.
    expect(await again('reg-older', '2026-11-02 09:00')).toBe(0);
    expect(tables.journey_enrollments).toHaveLength(1);
  });

  it('paid / closed / opted-out leads are not restarted within 15 days', async () => {
    for (const [tag, when] of [
      [TAG_IDS.paid, '2026-11-10'],
      [TAG_IDS.manually_closed, '2026-11-10'],
      ['tag-unsub', '2026-11-10'],
    ] as const) {
      tables.journey_enrollments = [];
      tables.contact_tags = [];
      sent = [];
      await register('2026-11-02 10:00');
      addTag('c1', tag);
      clock = ist(`${when} 10:00`);
      expect(await again(`reg-${tag}`, `${when} 09:59`), tag).toBe(0);
      expect(sent).toHaveLength(1);
    }
  });

  it('an existing contact who never ran the journey (e.g. messaged on WhatsApp first) gets it on registering', async () => {
    clock = ist('2026-11-03 09:00');
    expect(await again('reg-x', '2026-11-03 08:59')).toBe(1);
    expect(log()).toEqual(['Tue 03 09:00 sg_registration_confirmed']);
  });
});

// ============================================================
// Callback didn't work out (Callbacks page, migration 059)
// ============================================================
describe('callback follow-ups', () => {
  const request = () => tables.callback_requests.at(-1)!;
  /** What PATCH /api/callbacks/[id] does for "No answer". */
  const noAnswer = async (when: string) => {
    await runUntil(when);
    const r = request();
    Object.assign(r, { status: 'no_answer', no_answer_count: Number(r.no_answer_count) + 1, handled_at: clock.toISOString() });
    return handleNoAnswer(db(), String(r.id), deps);
  };
  /** "Didn't pick up", then the caller taps "Send callback request message". */
  const noAnswerAndMessage = async (when: string) => {
    const out = await noAnswer(when);
    await startFollowUp(db(), { accountId: 'acct', contactId: String(request().contact_id), kind: 'missed' }, deps);
    return out;
  };
  /** Lead registers Mon 10 AM and asks for a callback at the Tue 7 AM check-in. */
  const askForCallback = async () => {
    await register('2026-11-02 10:00');
    await reply('Request a callback', '2026-11-03 08:00');
    expect(request()).toMatchObject({ status: 'new', contact_id: 'c1' });
    expect(run()).toMatchObject({ status: 'waiting', current_node_id: expect.stringMatching(/^[cd]_wait$/) }); // still nurtured
  };

  it('“No answer” alone sends nothing — the caller decides what happens next', async () => {
    await askForCallback();
    await runUntil('2026-11-03 12:00');
    const before = sent.length;
    expect(await noAnswer('2026-11-03 12:00')).toMatchObject({ action: 'none', count: 1, limit: 2 });
    expect(sent.length).toBe(before);
    expect(request()).toMatchObject({ status: 'no_answer', no_answer_count: 1 });
  });

  it('“No answer” + “Send callback request message” → “we tried calling you”; request stays open', async () => {
    await askForCallback();
    expect(await noAnswerAndMessage('2026-11-03 12:00')).toMatchObject({ action: 'none', count: 1, limit: 2 });
    expect(log().at(-1)).toBe('Tue 03 12:00 sg_callback_missed');
    expect(templates('sg_callback_missed')[0].params).toEqual(['Asha']);
    expect(request()).toMatchObject({ status: 'no_answer', no_answer_count: 1 });
    expect(run()).toMatchObject({ status: 'waiting', current_node_id: 'cb_wait' });
  });

  it('… lead taps “Call me again” → back to the team, confirmation sent, request still open', async () => {
    await askForCallback();
    await noAnswerAndMessage('2026-11-03 12:00');
    await reply('Call me again', '2026-11-03 13:00');
    expect(sent.at(-1)!.text).toBe('Thank you, Asha! 🙏 My team will call you shortly.');
    expect(request().status).not.toBe('done');
    expect(run()).toMatchObject({ status: 'waiting', current_node_id: expect.stringMatching(/^[cd]_wait$/) }); // still nurtured
  });

  it('“Back to nurture” before the webinar → still gets the 1-hour reminder and the check-in (booking kept)', async () => {
    await register('2026-11-02 10:00'); // Mon 8 PM webinar
    await runUntil('2026-11-02 11:00');
    expect(await startFollowUp(db(), { accountId: 'acct', contactId: 'c1', kind: 'return' }, deps)).toMatchObject({ started: true });
    expect(run()).toMatchObject({ status: 'waiting', current_node_id: 'wait_msg3' });
    await runUntil('2026-11-03 08:00');
    expect(log().filter((l) => /reminder|followup/.test(l))).toEqual([
      'Mon 02 19:00 sg_webinar_session_reminder',
      'Tue 03 07:00 sg_webinar_followup',
    ]);
  });

  it('… lead taps “Not now” → asked for a better time, then Stage C nurture at 11 AM, closed-lost on day 15', async () => {
    await askForCallback();
    await noAnswerAndMessage('2026-11-03 12:00');
    await tap('Not now', '2026-11-03 13:00');
    expect(sent.at(-1)!.text).toBe('No problem, Asha! 😊 When would be a good time for our team to call you?\n\nJust reply with a day and time (for example: tomorrow 5 PM).');
    // Their answer ("tomorrow 5 pm") isn't a menu choice → the AI + callback detector take it.
    expect(await dispatchJourneyInbound(db(), { accountId: 'acct', contactId: 'c1', text: 'tomorrow 5 pm' }, deps)).toBe(false);
    await runUntil('2026-11-25 00:00');
    expect(log().filter((l) => l.includes('sg_registration_status'))).toEqual(
      // back in nurture after "Not now": the first send waits 72h after Tuesday's check-in;
      // skipped days don't use up a send, so the stage still sends 3 (every 3rd day)
      ['Fri 06', 'Mon 09', 'Thu 12'].map((d) => `${d} 11:00 sg_registration_status`)
    );
    expect(hasTag('closed_lost')).toBe(true);
  });

  it('… lead replies “1” → payment link, with the journey’s settings carried over', async () => {
    await askForCallback();
    await noAnswerAndMessage('2026-11-03 12:00');
    await reply('1', '2026-11-03 13:00');
    expect(sent.at(-1)!.text).toContain(LINKS.pay);
  });

  it('… no reply in 24h → the request waits for the team, the lead goes back into nurture', async () => {
    await askForCallback();
    await noAnswerAndMessage('2026-11-03 12:00');
    const count = sent.length;
    await runUntil('2026-11-06 11:00');
    expect(sent.slice(count).map((m) => m.name)).toEqual(['sg_registration_status']); // Fri 06 11 AM (3 days after Tue's)
    expect(request().status).toBe('no_answer');
    expect(run()).toMatchObject({ status: 'waiting', current_node_id: expect.stringMatching(/^[cd]_wait$/) }); // still nurtured
  });

  /** Swapnil's journey has automatic return OFF; these tests turn it on. */
  const setAutoReturn = (on: boolean) => {
    for (const j of tables.journeys as unknown as JourneyRow[]) {
      const t = j.graph.nodes.find((n) => n.type === 'trigger')!;
      (t.config as NodeConfigs['trigger']).callback_auto_return = on;
    }
  };

  it('automatic return OFF (Swapnil): 2nd “No answer” and 48h quiet leave the request waiting', async () => {
    await askForCallback();
    await noAnswerAndMessage('2026-11-03 12:00');
    expect(await noAnswer('2026-11-04 12:00')).toMatchObject({ action: 'none', count: 2 });
    const attempt = request().handled_at;
    expect(request()).toMatchObject({ status: 'no_answer' });
    expect(hasTag('callback_requested')).toBe(true);
    await runUntil('2026-11-07 12:00');
    expect((await runCallbackFollowUps(db(), deps)).returned).toBe(0);
    expect(request().status).toBe('no_answer'); // still in Waiting for the team
    expect(templates('sg_registration_status').length).toBeGreaterThan(0); // and still nurtured meanwhile
    expect(tables.notifications.filter((n) => n.type === 'callback_returned')).toHaveLength(0);
    // …but admins are told it has had no answer for 48h — once, not every minute.
    await runCallbackFollowUps(db(), deps);
    expect(tables.notifications.filter((n) => n.type === 'callback_overdue')).toHaveLength(1);
    expect(request().handled_at).toBe(attempt); // the caller's last attempt is kept
  });

  it('2nd “No answer” (automatic return on) → request closed, tag removed, owner told, lead back in Stage C', async () => {
    setAutoReturn(true);
    await askForCallback();
    await noAnswerAndMessage('2026-11-03 12:00');
    expect(await noAnswer('2026-11-04 12:00')).toMatchObject({ action: 'returned', count: 2 });
    expect(request()).toMatchObject({ status: 'done', note: 'Back to nurture (automatic)' });
    expect(hasTag('callback_requested')).toBe(false);
    expect(tables.notifications).toEqual([
      expect.objectContaining({ user_id: 'owner', type: 'callback_returned', contact_id: 'c1', body: 'Asha · +919800000001' }),
    ]);
    await runUntil('2026-11-07 00:00');
    expect(log().at(-1)).toBe('Fri 06 11:00 sg_registration_status'); // 72h after Tuesday's check-in
  });

  it('“Back to nurture” button → closed + Stage C, no admin notification', async () => {
    await askForCallback();
    await runUntil('2026-11-03 15:00');
    const r = await returnToNurture(db(), request() as never, deps, 'manual');
    expect(r.started).toBe(true);
    expect(request()).toMatchObject({ status: 'done', note: 'Back to nurture' });
    expect(tables.notifications).toEqual([]);
    await runUntil('2026-11-07 00:00');
    expect(log().at(-1)).toBe('Fri 06 11:00 sg_registration_status'); // 72h after Tuesday's check-in
  });

  it('a request still “New” after 4 hours → one reminder to owners/admins (not agents)', async () => {
    await askForCallback(); // Tue 08:00
    await runUntil('2026-11-03 11:59');
    expect((await runCallbackFollowUps(db(), deps)).reminded).toBe(0);
    await runUntil('2026-11-03 12:01');
    expect((await runCallbackFollowUps(db(), deps)).reminded).toBe(1);
    expect((await runCallbackFollowUps(db(), deps)).reminded).toBe(0); // once
    expect(tables.notifications).toEqual([
      expect.objectContaining({ user_id: 'owner', type: 'callback_overdue', title: 'Callback waiting 4+ hours' }),
    ]);
  });

  it('a request already called is not reminded', async () => {
    await askForCallback();
    request().status = 'called';
    await runUntil('2026-11-04 12:00');
    expect((await runCallbackFollowUps(db(), deps)).reminded).toBe(0);
  });

  it('“No answer” then nobody tries again for 48h (automatic return on) → back to nurture automatically', async () => {
    setAutoReturn(true);
    await askForCallback();
    await noAnswerAndMessage('2026-11-03 12:00');
    await runUntil('2026-11-05 11:59');
    expect((await runCallbackFollowUps(db(), deps)).returned).toBe(0);
    await runUntil('2026-11-05 12:01');
    expect((await runCallbackFollowUps(db(), deps)).returned).toBe(1);
    expect(request().status).toBe('done');
    await runUntil('2026-11-07 00:00');
    expect(log().at(-1)).toBe('Fri 06 11:00 sg_registration_status'); // 72h after Tuesday's check-in
  });

  it('paid / opted-out leads are never messaged or put back', async () => {
    for (const tag of [TAG_IDS.paid, 'tag-unsub']) {
      tables.journey_enrollments = [];
      tables.contact_tags = [];
      tables.callback_requests = [];
      sent = [];
      await askForCallback();
      addTag('c1', tag);
      const count = sent.length;
      expect((await noAnswer('2026-11-03 12:00')).action, tag).toBe('none');
      expect((await returnToNurture(db(), request() as never, deps, 'manual')).reason).toBe(tag === TAG_IDS.paid ? 'closed' : 'opted_out');
      expect(sent.length).toBe(count);
      expect(request().status).toBe('no_answer'); // left for the team
    }
  });

  it('a contact who was never in the journey → nothing sent, request left for the team', async () => {
    clock = ist('2026-11-03 08:00');
    addTag('c2', TAG_IDS.callback_requested);
    expect(await noAnswer('2026-11-03 12:00')).toMatchObject({ action: 'none' });
    expect(sent).toEqual([]);
    expect(request().status).toBe('no_answer');
  });

  it('a stale “No answer” that can’t go back → the team is told once, retried after another 48h', async () => {
    clock = ist('2026-11-03 08:00');
    addTag('c2', TAG_IDS.callback_requested);
    await noAnswer('2026-11-03 12:00');
    await runUntil('2026-11-05 12:01');
    expect((await runCallbackFollowUps(db(), deps)).returned).toBe(0);
    expect((await runCallbackFollowUps(db(), deps)).returned).toBe(0);
    expect(tables.notifications.filter((n) => n.type === 'callback_overdue')).toHaveLength(1);
  });

  it('the follow-up steps are valid entry points of the journey', () => {
    const g = buildJourney(TAG_IDS, 'owner');
    const t = g.nodes.find((n) => n.type === 'trigger')!.config as NodeConfigs['trigger'];
    expect(t).toMatchObject({ callback_missed_node: 'cb_missed', callback_return_node: 'cb_after', callback_no_answer_limit: 2, callback_auto_return: false });
    expect(validateGraph(g)).toEqual([]);
    t.callback_missed_node = 'nope';
    expect(validateGraph(g)).toContainEqual({ nodeId: 'trigger', message: 'Follow-up step "nope" does not exist' });
  });
});

// ============================================================
// Callback requests switched off for the account (system admin)
// ============================================================
describe('callbacks feature off', () => {
  it('“Request a callback” skips the tag (no request, nobody waiting) but still hands the lead to Swapnil', async () => {
    features.off.add('callbacks');
    await register('2026-11-02 10:00');
    await reply('4', '2026-11-03 08:00');
    expect(hasTag('callback_requested')).toBe(false);
    expect(tables.callback_requests).toEqual([]);
    expect(tables.conversations.find((c) => c.id === 'conv1')!.assigned_agent_id).toBe('owner');
    expect(sent.at(-1)!.text).toBe('Thank you, Asha! 🙏 My team will call you shortly.');
    expect(run()).toMatchObject({ status: 'waiting', current_node_id: expect.stringMatching(/^[cd]_wait$/) }); // still nurtured
  });

  it('with the feature on, the same reply opens a callback request', async () => {
    await register('2026-11-02 10:00');
    await reply('4', '2026-11-03 08:00');
    expect(hasTag('callback_requested')).toBe(true);
    expect(tables.callback_requests).toHaveLength(1);
  });
});

// ============================================================
// A closed-lost lead writes back (migration 061)
// ============================================================
describe('closed-lost lead writes back', () => {
  /** Mon 2 Nov registration, no replies → closed-lost Sat 21 Nov 11 AM. */
  const goLost = async () => {
    await register('2026-11-02 10:00');
    await runUntil('2026-11-25 10:00');
    expect(hasTag('closed_lost')).toBe(true);
    expect(run().status).toBe('completed');
  };
  const notes = () => tables.notifications.filter((n) => n.type === 'lead_returned');

  it('“hi” → team notified, closed_lost removed, menu sent again; “1” → payment link', async () => {
    await goLost();
    const before = sent.length;
    await reply('hi', '2026-11-25 10:05');
    expect(hasTag('closed_lost')).toBe(false);
    expect(sent.slice(before).map((s) => s.text?.split('\n')[0])).toEqual(['Welcome back, Asha! 👋 Great to hear from you.']);
    expect(run()).toMatchObject({ status: 'waiting', current_node_id: 'reply_menu' });
    expect(notes()).toEqual([
      expect.objectContaining({
        user_id: 'owner',
        conversation_id: 'conv1',
        title: 'A lost lead wrote back — menu sent again',
        body: 'Asha · +919800000001: “hi”',
      }),
    ]);
    await reply('1', '2026-11-25 10:10');
    expect(sent.at(-1)!.text).toContain(LINKS.pay); // settings carried over
    expect(notes()).toHaveLength(1); // the follow-up reply is the run's, not a new alert
  });

  it('their message is already a choice (“I want to join”) → straight to the payment link', async () => {
    await goLost();
    const before = sent.length;
    await reply('I want to join', '2026-11-25 10:05');
    expect(sent.slice(before).map((s) => s.text?.split('\n')[0])).toEqual(['Great decision, Asha! 🎉']);
  });

  it('quiet again after writing back → Stage C nurture → closed-lost again', async () => {
    await goLost();
    await reply('hi', '2026-11-25 10:05');
    await runUntil('2026-12-15 00:00');
    expect(templates('sg_registration_status')).toHaveLength(3);
    expect(hasTag('closed_lost')).toBe(true);
    expect(run().status).toBe('completed');
  });

  it('the chat’s assignee is told too', async () => {
    await goLost();
    tables.conversations[0].assigned_agent_id = 'agent';
    await reply('hello', '2026-11-25 10:05');
    expect(notes().map((n) => n.user_id).sort()).toEqual(['agent', 'owner']);
  });

  it('“Not proceeding” lead writes back → team told to reply, no automated message', async () => {
    await register('2026-11-02 10:00');
    await reply('I attended', '2026-11-03 10:00');
    await reply('1'); // Ready to Join
    await reply('Not Proceeding', '2026-11-04 12:00');
    const before = sent.length;
    await reply('actually can I still join?', '2026-11-10 12:00');
    expect(sent.length).toBe(before);
    expect(notes()).toEqual([expect.objectContaining({ title: 'A closed lead wrote back — please reply' })]);
  });

  it('STOP from a lost lead → nothing', async () => {
    await goLost();
    const before = sent.length;
    await reply('STOP', '2026-11-25 10:05');
    expect(sent.length).toBe(before);
    expect(notes()).toEqual([]);
    expect(hasTag('closed_lost')).toBe(true);
  });

  it('a lead who asked for a callback asks “when will you call?” → the AI answers (no menu, no repeat)', async () => {
    await register('2026-11-02 10:00');
    await reply('4', '2026-11-03 08:00');
    await runUntil('2026-11-03 12:00');
    const before = sent.length;
    await reply('when will you call?');
    expect(sent.length).toBe(before);
    expect(notes()).toEqual([]);
  });

  it('a lead still in the journey → their reply is the run’s, no alert', async () => {
    await register('2026-11-02 10:00');
    await reply('hello', '2026-11-05 12:00'); // during Stage A nurture
    expect(notes()).toEqual([]);
  });
});

describe('two check-in buttons tapped back to back — both get a reply', () => {
  it('“Ready to Join” then “Want to see testimonials” → payment link, then testimonials', async () => {
    await register('2026-11-02 10:00');
    await tap('Ready to Join', '2026-11-03 10:00');
    expect(sent.at(-1)!.text).toContain('Great decision');
    await tap('Want to see testimonials');
    await settle();
    expect(sent.at(-1)!.text).toContain('Results may vary');
  });

  it('“Request a callback” (run finished) then “Ready to Join” → the link still goes out', async () => {
    await register('2026-11-02 10:00');
    await tap('Request a callback', '2026-11-03 10:00');
    expect(sent.at(-1)!.text).toContain('My team will call you shortly');
    expect(run()).toMatchObject({ status: 'waiting', current_node_id: expect.stringMatching(/^[cd]_wait$/) }); // still nurtured
    await tap('Ready to Join');
    expect(sent.at(-1)!.text).toContain('Great decision');
    expect(sent.at(-1)!.text).toContain(LINKS.pay);
  });

  it('“Couldn’t attend” (run parked on a timer) then “Ready to Join” → the link goes out', async () => {
    await register('2026-11-02 10:00');
    await tap('Couldn’t attend', '2026-11-03 10:00');
    const before = sent.length;
    await tap('Ready to Join');
    expect(sent.slice(before).some((m) => m.text?.includes('Great decision'))).toBe(true);
  });

  it('“3” typed then “Couldn’t attend” tapped (same choice) → the next-session message goes once', async () => {
    await register('2026-11-02 10:00');
    await reply('3', '2026-11-03 10:00');
    expect(templates('sg_webinar_session_rebooked')).toHaveLength(1);
    await tap('Couldn’t attend');
    expect(templates('sg_webinar_session_rebooked')).toHaveLength(1);
  });

  // New check-in text (15 Dec 2026): 1 Ready to Join · 2 Testimonials · 3 Missed it · 4 Call me.
  const texts = () => sent.map((m) => m.text ?? '');
  const count = (needle: string) => texts().filter((t) => t.includes(needle)).length;
  const PAY = 'Great decision', TESTI = 'Results may vary', CALL = 'My team will call you';
  const rebooked = () => templates('sg_webinar_session_rebooked').length;

  it.each([
    ['1', () => count(PAY)],
    ['2', () => count(TESTI)],
    ['3', rebooked],
    ['4', () => count(CALL)],
  ])('check-in: typed “%s” → its option', async (num, got) => {
    await register('2026-11-02 10:00');
    await reply(num, '2026-11-03 10:00');
    await settle();
    expect(got()).toBe(1);
  });

  it.each([
    ['1', 'Ready to Join', () => count(PAY)],
    ['2', 'Want to see testimonials', () => count(TESTI)],
    ['3', 'Couldn’t attend', rebooked],
    ['4', 'Request a callback', () => count(CALL)],
  ])('check-in: typed “%s” + button “%s” (same choice) → answered once', async (num, button, got) => {
    await register('2026-11-02 10:00');
    await reply(num, '2026-11-03 10:00');
    await tap(button);
    await settle();
    expect(got()).toBe(1);
  });

  it('check-in: button first, then the same number → answered once', async () => {
    await register('2026-11-02 10:00');
    await tap('Want to see testimonials', '2026-11-03 10:00');
    await reply('2');
    await settle();
    expect(count(TESTI)).toBe(1);
  });

  it('check-in: typed “1” + button “Want to see testimonials” (different) → both answered', async () => {
    await register('2026-11-02 10:00');
    await reply('1', '2026-11-03 10:00');
    await tap('Want to see testimonials');
    await settle();
    expect(count(PAY)).toBe(1);
    expect(count(TESTI)).toBe(1);
  });

  it('check-in: typed “2” + button “Couldn’t attend” (different) → testimonials and the next session', async () => {
    await register('2026-11-02 10:00');
    await reply('2', '2026-11-03 10:00');
    await tap('Couldn’t attend'); // tapped during the 1-min pause: the next-session reply replaces "Want to see more?"
    await settle();
    expect(texts().filter((t) => t.startsWith('⭐ '))).toHaveLength(3);
    expect(rebooked()).toBe(1);
  });

  it('Stage A check-in uses the new numbers too (“1” → payment link)', async () => {
    await register('2026-11-02 10:00');
    await runUntil('2026-11-05 12:00'); // Stage A check-in sent Thu 05 11:00
    await reply('1');
    expect(count(PAY)).toBe(1);
  });

  it('a lead who got the OLD check-in text keeps the old numbers (“2” → next session)', async () => {
    await register('2026-11-02 10:00');
    await runUntil('2026-11-03 08:00');
    delete ((run().context as Row).vars as Row).checkin_menu; // sent before the text changed
    await reply('2');
    expect(rebooked()).toBe(1);
    expect(count(TESTI)).toBe(0);
  });

  it('OLD text: button “Ready to Join” then typed “2” (I missed it) → link once + next session (15 Dec bug)', async () => {
    await register('2026-11-02 10:00');
    await runUntil('2026-11-03 08:00');
    delete ((run().context as Row).vars as Row).checkin_menu; // got the old check-in text
    await tap('Ready to Join', '2026-11-03 09:44');
    await reply('2', '2026-11-03 09:44');
    expect(count(PAY)).toBe(1);
    expect(rebooked()).toBe(1);
  });

  it('NEW text: button “Ready to Join” then typed “3” (missed) → link once + next session', async () => {
    await register('2026-11-02 10:00');
    await tap('Ready to Join', '2026-11-03 09:44');
    await reply('3', '2026-11-03 09:44');
    expect(count(PAY)).toBe(1);
    expect(rebooked()).toBe(1);
  });

  it('a check-in number typed long after the last answer is not a late answer (AI handles it)', async () => {
    await register('2026-11-02 10:00');
    await tap('Ready to Join', '2026-11-03 09:44');
    const before = sent.length;
    await reply('3', '2026-11-03 10:30');
    expect(rebooked()).toBe(0);
    expect(sent.length).toBe(before);
  });

  it('a late tap never revives a paid / closed lead', async () => {
    await register('2026-11-02 10:00');
    await tap('Request a callback', '2026-11-03 10:00');
    addTag('c1', TAG_IDS.paid);
    const before = sent.length;
    await tap('Ready to Join');
    expect(sent.length).toBe(before);
  });
});

describe('Webinar Schedule (097) — the journey follows the planned sessions', () => {
  const session = (when: string, extra: Record<string, unknown> = {}) => ({
    id: `ws-${when}`,
    account_id: 'acct',
    starts_at: ist(when).toISOString(),
    link: null,
    status: 'scheduled',
    ...extra,
  });

  it('alternate days: books the next session; after its cut-off → the one 2 days later', async () => {
    tables.webinar_sessions = [session('2026-11-03 20:00'), session('2026-11-05 20:00')];
    await register('2026-11-02 10:00');
    expect(templates('sg_registration_confirmed')[0].params?.[1]).toBe('Tue, 3 Nov 2026');
    await register('2026-11-03 15:00', 'c2'); // after Tue's 2 PM cut-off
    expect(templates('sg_registration_confirmed')[1].params?.[1]).toBe('Thu, 5 Nov 2026');
  });

  it('reminders follow the session time; a per-session Zoom link is used', async () => {
    tables.webinar_sessions = [session('2026-11-03 18:30', { link: 'https://zoom.us/j/special' })];
    await register('2026-11-02 10:00');
    expect(templates('sg_registration_confirmed')[0].params).toEqual(['Asha', 'Tue, 3 Nov 2026', '6:30 PM IST', 'https://zoom.us/j/special']);
    await runUntil('2026-11-03 18:00');
    expect(log().filter((l) => l.includes('sg_webinar_session_reminder'))).toEqual([
      'Tue 03 17:30 sg_webinar_session_reminder',
    ]);
  });

  it('cancelling a session moves its booked leads to the next one and tells them', async () => {
    tables.webinar_sessions = [session('2026-11-02 20:00'), session('2026-11-04 20:00')];
    await register('2026-11-02 10:00');
    expect(templates('sg_registration_confirmed')[0].params?.[1]).toBe('Mon, 2 Nov 2026');
    await runUntil('2026-11-02 15:00'); // Msg 1 sent, waiting for the reminder
    tables.webinar_sessions[0].status = 'cancelled';
    const { moveBookedRuns } = await import('./engine');
    const r = await moveBookedRuns(db(), 'acct', '2026-11-02T20:00:00+05:30', deps);
    expect(r.moved).toBe(1);
    expect(templates('sg_webinar_session_changed')[0].params?.[1]).toBe('Wed, 4 Nov 2026');
    await runUntil('2026-11-04 20:00');
    expect(log().filter((l) => l.startsWith('Wed 04'))).toEqual([
      'Wed 04 19:00 sg_webinar_session_reminder',
    ]);
  });

  it('no session scheduled → the built-in daily rule (unchanged behaviour)', async () => {
    tables.webinar_sessions = [];
    await register('2026-11-02 10:00');
    expect(templates('sg_registration_confirmed')[0].params?.[1]).toBe('Mon, 2 Nov 2026');
    expect(templates('sg_registration_confirmed')[0].params?.[2]).toBe('8:00 PM IST');
  });
});

describe('Webinar Schedule safety (098) and no duplicate sends', () => {
  const session = (when: string, extra: Record<string, unknown> = {}) => ({
    id: `ws-${when}`,
    account_id: 'acct',
    starts_at: ist(when).toISOString(),
    link: null,
    status: 'scheduled',
    ...extra,
  });

  it('Webinar Schedule: Saturday 8 PM session uses Mon–Sat timings (cut-off 2 PM, reminder 7 PM)', async () => {
    tables.webinar_sessions = [session('2026-11-07 20:00'), session('2026-11-08 15:00')];
    await register('2026-11-07 13:30');
    await runUntil('2026-11-08 08:00');
    expect(log().slice(0, 4)).toEqual([
      'Sat 07 13:30 sg_registration_confirmed',
      'Sat 07 19:00 sg_webinar_session_reminder',
      'Sun 08 07:00 sg_webinar_followup',
    ]);
    expect(sent[0].params?.slice(1, 3)).toEqual(['Sat, 7 Nov 2026', '8:00 PM IST']);
  });

  it('Webinar Schedule: Saturday after 2 PM → Sunday 3 PM (Sunday timings)', async () => {
    tables.webinar_sessions = [session('2026-11-07 20:00'), session('2026-11-08 15:00')];
    await register('2026-11-07 14:30');
    expect(sent[0].params?.slice(1, 3)).toEqual(['Sun, 8 Nov 2026', '3:00 PM IST']);
    await runUntil('2026-11-08 15:00');
    expect(log().slice(1, 2)).toEqual(['Sun 08 14:00 sg_webinar_session_reminder']);
  });

  it('a run another worker took over is never sent twice', async () => {
    tables.webinar_sessions = [session('2026-11-02 20:00')];
    await register('2026-11-02 10:00');
    await runUntil('2026-11-02 18:59');
    const before = sent.length;
    clock = ist('2026-11-02 19:01'); // the reminder is due
    // Claim as usual, then — before this worker gets to the runs — another
    // worker takes them over (stale-lock rule): our copies are stale.
    const base = db();
    const racing = new Proxy(base, {
      get(target, prop) {
        if (prop !== 'rpc') return Reflect.get(target, prop);
        return async (fn: string, args: unknown) => {
          const res = await (target.rpc as unknown as (f: string, a: unknown) => Promise<{ data: unknown }>)(fn, args);
          if (fn === 'claim_journey_enrollments') {
            for (const r of (res.data ?? []) as { id: string }[]) {
              const live = tables.journey_enrollments.find((e) => e.id === r.id)!;
              live.locked_at = new Date(clock.getTime() + 1000).toISOString();
            }
          }
          return res;
        };
      },
    });
    const report = await runJourneyTick(racing as typeof base, deps);
    expect(report.claimed).toBeGreaterThan(0);
    expect(report.skipped).toBe(report.claimed);
    expect(sent.length).toBe(before);
  });

  it('an admin re-time after the cut-off keeps booked leads on the same day (new time)', async () => {
    tables.webinar_sessions = [session('2026-11-02 20:00'), session('2026-11-03 20:00')];
    await register('2026-11-02 10:00');
    await runUntil('2026-11-02 16:00'); // past Monday's 2 PM cut-off
    tables.webinar_sessions[0].starts_at = ist('2026-11-02 21:00').toISOString();
    const { moveBookedRuns } = await import('./engine');
    const r = await moveBookedRuns(db(), 'acct', '2026-11-02T20:00:00+05:30', deps);
    expect(r.moved).toBe(1);
    expect(templates('sg_webinar_session_changed')[0].params?.slice(1, 3)).toEqual(['Mon, 2 Nov 2026', '9:00 PM IST']);
  });

  it('rule 2: after the 2 PM cut-off with the next day scheduled → the next day', async () => {
    tables.webinar_sessions = [session('2026-11-02 20:00'), session('2026-11-03 20:00')];
    await register('2026-11-02 15:00');
    expect(sent.at(-1)!.params?.slice(1, 3)).toEqual(['Tue, 3 Nov 2026', '8:00 PM IST']);
  });

  it('rule 3: after the cut-off with NO next session → today’s session (still 30+ min away)', async () => {
    tables.webinar_sessions = [session('2026-11-02 20:00')];
    await register('2026-11-02 15:00');
    expect(sent.at(-1)!.params?.slice(1, 3)).toEqual(['Mon, 2 Nov 2026', '8:00 PM IST']);
  });

  it('rule 4: today’s session too close / over and no next one → queued silently, booked + confirmed once the admin adds a session', async () => {
    tables.webinar_sessions = [session('2026-11-02 20:00')];
    await register('2026-11-02 19:45');
    expect(sent).toEqual([]); // no registration message yet
    await runUntil('2026-11-03 09:00');
    expect(sent).toEqual([]);
    expect(run()).toMatchObject({ status: 'waiting', current_node_id: 'wait_session' });
    tables.webinar_sessions.push(session('2026-11-03 20:00')); // admin adds Tuesday
    await runUntil('2026-11-03 09:20');
    expect(log()).toEqual([expect.stringMatching(/^Tue 03 09:(0\d|1[0-5]) sg_registration_confirmed$/)]); // within 15 min of the session being added
    expect(sent.at(-1)!.params?.slice(1, 3)).toEqual(['Tue, 3 Nov 2026', '8:00 PM IST']);
  }, 20_000); // ~55 quarter-hour ticks

  it('a re-time before the cut-off never moves leads to an EARLIER day (Sat 3 PM → Sat 8 PM keeps Saturday)', async () => {
    // Fri 6 Nov 8 PM and Sat 7 Nov 3 PM scheduled; registered Fri 2:30 PM → past Friday's cut-off → Sat 3 PM.
    tables.webinar_sessions = [session('2026-11-06 20:00'), session('2026-11-07 15:00')];
    await register('2026-11-06 14:30');
    expect(sent.at(-1)!.params?.slice(1, 3)).toEqual(['Sat, 7 Nov 2026', '3:00 PM IST']);
    await runUntil('2026-11-06 15:34');
    tables.webinar_sessions[1].starts_at = ist('2026-11-07 20:00').toISOString(); // admin re-time
    const { moveBookedRuns } = await import('./engine');
    expect((await moveBookedRuns(db(), 'acct', '2026-11-07T15:00:00+05:30', deps)).moved).toBe(1);
    // Not Friday 8 PM (earlier than they were booked) — Saturday at the new time.
    expect(templates('sg_webinar_session_changed').at(-1)!.params?.slice(1, 3)).toEqual(['Sat, 7 Nov 2026', '8:00 PM IST']);
  });

  it('admin picks "the next scheduled session" on a re-time → a later day, not the re-timed one', async () => {
    tables.webinar_sessions = [session('2026-11-06 20:00'), session('2026-11-07 15:00'), session('2026-11-08 15:00')];
    await register('2026-11-06 14:30'); // → Sat 7 Nov 3 PM
    await runUntil('2026-11-06 15:34');
    tables.webinar_sessions[1].starts_at = ist('2026-11-07 20:00').toISOString();
    const { moveBookedRuns } = await import('./engine');
    await moveBookedRuns(db(), 'acct', '2026-11-07T15:00:00+05:30', deps, undefined, 'next');
    expect(templates('sg_webinar_session_changed').at(-1)!.params?.slice(1, 3)).toEqual(['Sun, 8 Nov 2026', '3:00 PM IST']);
    expect(run().context).toMatchObject({ vars: { move_target: '' } }); // cleared after use
  });

  it('admin picks a specific session → exactly that one', async () => {
    tables.webinar_sessions = [session('2026-11-02 20:00'), session('2026-11-03 20:00'), session('2026-11-05 20:00')];
    await register('2026-11-02 10:00'); // → Mon 8 PM
    tables.webinar_sessions[0].status = 'cancelled';
    const { moveBookedRuns } = await import('./engine');
    await moveBookedRuns(db(), 'acct', '2026-11-02T20:00:00+05:30', deps, undefined, '2026-11-05T20:00:00+05:30');
    expect(templates('sg_webinar_session_changed').at(-1)!.params?.slice(1, 3)).toEqual(['Thu, 5 Nov 2026', '8:00 PM IST']);
  });

  it('the background move job moves booked leads and records its progress', async () => {
    tables.webinar_sessions = [session('2026-11-02 20:00', { status: 'cancelled' }), session('2026-11-04 20:00')];
    // Booked before the cancel (Monday was scheduled then).
    tables.webinar_sessions[0].status = 'scheduled';
    await register('2026-11-02 10:00');
    tables.webinar_sessions[0].status = 'cancelled';
    tables.webinar_moves = [{ id: 'job1', account_id: 'acct', from_iso: '2026-11-02T20:00:00+05:30', reason: 'cancelled', status: 'pending', total: 1, moved: 0, created_at: clock.toISOString() }];
    const { runWebinarMoves } = await import('./engine');
    const rep = await runWebinarMoves(db(), deps);
    expect(rep).toMatchObject({ jobs: 1, moved: 1 });
    expect(tables.webinar_moves[0]).toMatchObject({ status: 'done', moved: 1, total: 1 });
    expect(templates('sg_webinar_session_changed')[0].params?.[1]).toBe('Wed, 4 Nov 2026');
  });

  it('finds leads booked into an unscheduled time — but never when the schedule is empty', async () => {
    tables.webinar_sessions = [];
    await register('2026-11-02 10:00'); // built-in rule → Mon 8 PM
    const { orphanBookedIsos } = await import('./engine');
    expect(await orphanBookedIsos(db(), 'acct', clock)).toEqual([]);
    tables.webinar_sessions = [session('2026-11-03 20:00')];
    expect(await orphanBookedIsos(db(), 'acct', clock)).toEqual(['2026-11-02T20:00:00+05:30']);
  });

  it('a Zoom link changed after booking reaches the reminders', async () => {
    tables.webinar_sessions = [session('2026-11-02 20:00', { link: 'https://zoom.us/j/old' })];
    await register('2026-11-02 10:00');
    const { updateBookedLink } = await import('./engine');
    expect(await updateBookedLink(db(), 'acct', '2026-11-02T20:00:00+05:30', 'https://zoom.us/j/new')).toBe(1);
    await runUntil('2026-11-02 19:30');
    const reminders = templates('sg_webinar_session_reminder');
    expect(reminders.length).toBeGreaterThan(0);
    for (const m of reminders) expect(m.params?.at(-1)).toBe('https://zoom.us/j/new');
  });
});

// ============================================================
// A photo / voice note without text is not a menu answer
// ============================================================
describe('media without text', () => {
  it('a caption-less image at the check-in menu is left for the AI (no FAQ / "reply 1–4")', async () => {
    await register('2026-11-02 10:00');
    await runUntil('2026-11-03 08:00'); // check-in menu sent, waiting for a reply
    const before = sent.length;
    expect(await dispatchJourneyInbound(db(), { accountId: 'acct', contactId: 'c1', text: null }, deps)).toBe(false);
    expect(sent.length).toBe(before);
  });
});

// ============================================================
// Numbers that are not on WhatsApp (131026) — journey stops
// ============================================================
describe('not on WhatsApp', () => {
  it('a lead marked not_on_whatsapp gets no more journey messages (stops like STOP)', async () => {
    await register('2026-11-02 10:00');
    const before = sent.length;
    addTag('c1', 'not_on_whatsapp');
    await runUntil('2026-11-10 12:00');
    expect(sent.length).toBe(before);
    expect(run()).toMatchObject({ status: 'exited', last_error: 'Number not on WhatsApp' });
  });
});

// ============================================================
// 24h window open → a template step goes as a free message that looks
// the same (header, body, buttons); window closed → the template.
// ============================================================
describe('templates as free messages while the 24h window is open', () => {
  const QR = (...t: string[]) => t.map((text) => ({ type: 'QUICK_REPLY', text }));
  const seed = () =>
    tables.message_templates.push(
      { id: 't-rb', user_id: 'owner', account_id: 'acct', name: 'sg_webinar_session_rebooked', language: 'en_US', header_type: 'text', header_content: 'Your New Webinar Session', body_text: 'Hi {{1}}, you are booked for {{2}} at {{3}}. Join: {{4}}' },
      { id: 't-ci', user_id: 'owner', account_id: 'acct', name: 'sg_webinar_followup', language: 'en_US', header_type: 'text', header_content: 'Your Webinar Follow-up', body_text: 'Hi {{1}}, how was the webinar on {{2}}?', buttons: QR('Ready to Join', 'Want to see testimonials', "Couldn't attend", 'Request a callback') },
    );

  it('"I missed it" → the new session as free text (header in bold), logged with the template name', async () => {
    seed();
    await register('2026-11-02 10:00');
    await tap('I missed it', '2026-11-03 09:00');
    expect(templates('sg_webinar_session_rebooked')).toHaveLength(0);
    expect(sent.at(-1)!.kind).toBe('text');
    expect(sent.at(-1)!.text).toMatch(/^\*Your New Webinar Session\*\n\nHi Asha, you are booked for /);
    expect(tables.journey_messages.at(-1)).toMatchObject({ kind: 'text', template_name: 'sg_webinar_session_rebooked', status: 'sent' });
  });

  it('check-in with the window open → a list with the template’s 4 buttons; tapping one works as before', async () => {
    seed();
    await register('2026-11-02 10:00');
    await reply('ok', '2026-11-03 06:30'); // window open at the 7 AM check-in
    await runUntil('2026-11-03 07:30');
    expect(templates('sg_webinar_followup')).toHaveLength(0);
    const list = sent.filter((m) => m.name === 'list');
    expect(list).toHaveLength(1);
    expect(list[0].text).toContain('*Your Webinar Follow-up* Hi Asha');
    expect(list[0].text).toContain("{Ready to Join | Want to see testimonials | Couldn't attend | Request a callback}");
    await tap('Ready to Join', '2026-11-03 08:00');
    expect(sent.at(-1)!.text).toContain(LINKS.pay);
  });

  it('window closed → the template, as before', async () => {
    seed();
    await register('2026-11-02 10:00'); // never wrote → no window
    await runUntil('2026-11-03 07:30');
    expect(templates('sg_webinar_followup')).toHaveLength(1);
    expect(sent.filter((m) => m.name === 'list')).toHaveLength(0);
  });

  it('template_only on a step → always the template', async () => {
    seed();
    for (const j of tables.journeys as unknown as JourneyRow[]) {
      const n = j.graph.nodes.find((x) => x.id === 't4_reinvite')!;
      (n.config as NodeConfigs['send_template']).template_only = true;
    }
    await register('2026-11-02 10:00');
    await tap('I missed it', '2026-11-03 09:00');
    expect(templates('sg_webinar_session_rebooked')).toHaveLength(1);
  });

  it('a free send that fails → the template is sent instead', async () => {
    seed();
    const orig = deps.sendText;
    deps.sendText = async () => { throw new Error('network'); };
    try {
      await register('2026-11-02 10:00');
      await tap('I missed it', '2026-11-03 09:00');
    } finally {
      deps.sendText = orig;
    }
    expect(templates('sg_webinar_session_rebooked')).toHaveLength(1);
  });
});

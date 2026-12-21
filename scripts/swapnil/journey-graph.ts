// The "Webinar Funnel — Swapnil Gautam" journey graph, built from
// "Swapnil Gautam_Lead Lifecycle Flow.pdf" and SG_WhatsApp_Templates.pdf.
// Pure (no database): seed-journey.ts writes it, and
// src/lib/journeys/swapnil-journey.test.ts runs it end to end.
//
// Timing rules (all IST):
//   * Msg 1 goes out the moment the lead registers, any time of day.
//   * Webinar 8 PM Mon–Sat / 3 PM Sunday; cutoff 2 PM / 12 PM.
//     One reminder ("starting in 1 hour") at 7 PM / 2 PM, check-in 7 AM
//     next day. (The 2 PM / 11 AM reminder was removed in Dec 2026 to save cost.)
//   * Replies to the lead's own message go out at once.
//   * One payment nudge ("Have you paid?", free-form buttons, no link), so it
//     must land inside WhatsApp's 24-hour window: +16h after the link, moved
//     out of night hours (9 PM–9 AM → 9 AM), and skipped when that would push
//     it past the window (a window_open check guards the send too).
//   * Nurture (Meta quality): Stages B–D send 3 templates at 11:00 AM,
//     every 3rd day; Stage A (never replied) re-sends the check-in once.
//     Then CLOSED-LOST. A lead whose last 2 follow-ups were refused or
//     unread is closed early, and there are at least 72h between any two
//     follow-ups (check-in included). Meta retries of a failed
//     nurture template stop at 9 PM that day.
//   * Stage choice when a lead goes cold after the check-in:
//       answered the menu (or a nurture) at some point   → C
//       replied at some point, but never to the menu      → B
//       never replied                                     → A
//     Payment link sent, no payment within 24h            → D
import type { JourneyGraph, JourneyNode, JourneyNodeType, NodeConfigs } from '../../src/lib/journeys/graph';
import { TESTIMONIAL_FIRST, TESTIMONIAL_POOL, TESTIMONIAL_VIDEOS } from '../../src/lib/contacts/testimonials';

export const JOURNEY_NAME = 'Webinar Funnel — Swapnil Gautam';
export const TAGS = ['webinar_registered', 'payment_link_sent', 'callback_requested', 'paid', 'manually_closed', 'closed_lost', 'customer', 'payment_screenshot'] as const;
export type TagIds = Record<(typeof TAGS)[number], string>;

/** Utility follow-ups (20 Dec 2026): Stage B + C and Stage D. They replaced the Marketing nurtures Meta kept refusing (131049). */
export const REGISTRATION_STATUS_TEMPLATE = 'sg_registration_status';
export const PAYMENT_PENDING_TEMPLATE = 'sg_payment_pending';

/** Follow-up templates the engagement stop counts (the 72h gap also counts the check-in): the Utility ones and, for leads mid-way, the old Marketing ones. */
export const MARKETING_TEMPLATES = [
  REGISTRATION_STATUS_TEMPLATE,
  PAYMENT_PENDING_TEMPLATE,
  'sg_nurture_prewebinar',
  'sg_nurture_postwebinar',
  'sg_nurture_coldlead',
  'sg_testimonial_reprompt',
  'sg_nurture_payment',
  'sg_webinar_reinvite',
];

/** Minimum gap between follow-ups to one person: check-in, its re-send, and every nurture send. */
export const FOLLOWUP_GAP_H = 72;

/** Nurture sends go out at this IST hour. */
export const NURTURE_HOUR = 11;
/** Nurture sends are spread over this many minutes after NURTURE_HOUR (a fixed offset per lead), so ~1,000 runs don't hit the database at once. */
export const NURTURE_SPREAD_MIN = 120; // 11:00–12:59 IST
/** The lead's fixed offset (0 … NURTURE_SPREAD_MIN-1 minutes) — same hash as in nurtureSlotCode. */
export function nurtureOffsetMin(key: string): number {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return h % NURTURE_SPREAD_MIN;
}
/** "No answer" marks on a callback before the lead goes back to nurture. */
export const CALLBACK_NO_ANSWER_LIMIT = 2;
/** Payment nudges only between these IST hours. */
export const DAY_START_HOUR = 9;
export const DAY_END_HOUR = 21;
/** Ids of the nurture "wait" steps (in-flight runs parked there are realigned on rebuild). */
export const NURTURE_WAIT_IDS = ['a_wait', 'b_wait', 'c_wait', 'd_wait'];
/** Waits of the removed second payment nudge (Dec 2026); --rebuild moves runs parked there to 'reply_nudge'. */
export const OLD_NUDGE_WAIT_IDS = ['reply_pay2', 'reply_pay3'];

// Every code step reads the engine's clock ($input.now), so a run that
// resumes late, or a test with a simulated clock, computes from the
// moment the step actually runs.
const CLOCK = `const H = 3600e3, DAY = 864e5, IST = 5.5 * H;
const NOW = Date.parse($input.now || '') || Date.now();`;

// Webinar slot from the contact's IST "added" time (contacts.created_at_ist,
// migration 055), per the lifecycle flow's cutoff rules:
//   Mon–Sat: before 2:00 PM → today's 8:00 PM webinar, else next day's.
//   Sunday:  before 12:00 PM → today's 3:00 PM webinar, else next day's.
//   ("weekend" timings = Sunday only; Saturday is 8 PM since Dec 2026.)
//   One reminder, 1 hour before (7 PM weekday / 2 PM Sunday);
//   check-in at 7 AM the day after the webinar.
// The "next day" uses its own weekday/weekend timings. Outputs carry
// "+05:30" so waits resume at the right moment.
// `fromNow` = schedule from the current IST time (re-invite / nurture).
// A lead who registered again is scheduled from now too.
/** Post-webinar check-in: the Utility follow-up (submitted 1 Dec 2026). */
export const CHECKIN_TEMPLATE = 'sg_webinar_followup';

export const scheduleCode = (fromNow: boolean) => `${CLOCK}
const nowIst = new Date(NOW + IST).toISOString().slice(0, 19);
const added = ${fromNow ? 'nowIst' : "vars.reschedule === 'yes' || vars.queued === 'yes' || (trigger && trigger.reregistered) ? nowIst : String(contact.created_at_ist || nowIst).slice(0, 19)"};
const base = Date.parse(added.replace(' ', 'T') + 'Z'); // IST clock as plain ms
const ist = (ms) => new Date(ms).toISOString().slice(0, 19) + '+05:30';
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dateText = (ms) => { const d = new Date(ms); return DAYS[d.getUTCDay()] + ', ' + d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] + ' ' + d.getUTCFullYear(); };
const timeText = (ms) => { const d = new Date(ms); const h = d.getUTCHours(), m = d.getUTCMinutes(); return ((h % 12) || 12) + ':' + String(m).padStart(2, '0') + (h < 12 ? ' AM' : ' PM') + ' IST'; };
const mainLink = (vars && vars.webinar_link) || '';
// Webinar Schedule page (migration 097). Rules (weekday cut-off 2 PM,
// Sunday 12 PM — from the page's timing rules):
//   1/2. the first session whose cut-off hasn't passed;
//   3.   none → today's session if it is still 30+ min away;
//   4.   none → QUEUED: no message; the journey re-checks every 15 min and
//        books the first session the admin adds (then the confirmation goes).
// Moved by an admin change (cancel / new time): any session 30+ min ahead,
// never earlier than the day they were booked for.
// No sessions at all → the built-in rule below (accounts not using it).
const W = $input.webinar || null;
if (W && W.sessions && W.sessions.length) {
  const R = W.rules;
  const moved = vars && vars.moved === 'yes';
  // (A Sat 3 PM → Sat 8 PM re-time at 3:30 PM Fri moved leads to Fri 8 PM.)
  const old = moved && nodes && nodes.schedule && nodes.schedule.start_iso ? Date.parse(String(nodes.schedule.start_iso).slice(0, 19) + 'Z') : 0;
  const book = (sess, st) => {
    const we = new Date(st).getUTCDay() === 0; // Sunday timings (Saturday = weekday)
    const h = new Date(st).getUTCHours();
    const tt = timeText(st);
    return {
      added_ist: added,
      date_text: dateText(st),
      time_text: tt,
      phrase: (h >= 17 ? 'coming up tonight at ' : h >= 12 ? 'this afternoon at ' : 'this morning at ') + tt.replace(' IST', ''),
      start_iso: ist(st),
      msg3_iso: ist(st - (we ? R.weekend_msg3_min : R.weekday_msg3_min) * 60e3),
      checkin_iso: ist(Math.floor(st / DAY) * DAY + DAY + R.checkin_hour * H),
      link: sess.link || mainLink,
      source: 'schedule',
      queued: 'no',
    };
  };
  // Admin's choice on the Webinars page (migration 107): an exact session
  // ('<IST ISO>') or 'next' (a later day). Unusable → the default rules.
  const target = moved && vars.move_target ? String(vars.move_target) : '';
  if (target && target !== 'next') {
    for (const sess of W.sessions) {
      const st = Date.parse(String(sess.start_iso).slice(0, 19) + 'Z');
      if (String(sess.start_iso).slice(0, 16) === target.slice(0, 16) && st >= base + 30 * 60e3) return book(sess, st);
    }
  }
  let today = null;
  for (const sess of W.sessions) {
    const st = Date.parse(String(sess.start_iso).slice(0, 19) + 'Z');
    const we = new Date(st).getUTCDay() === 0; // Sunday timings (Saturday = weekday)
    if (moved && old && st < Math.floor(old / DAY) * DAY + (target === 'next' ? DAY : 0)) continue;
    if (moved ? st >= base + 30 * 60e3 : base < st - (we ? R.weekend_cutoff_min : R.weekday_cutoff_min) * 60e3) return book(sess, st);
    // Rule 3 candidate: today's session, past the cut-off but 30+ min away.
    if (!moved && !today && Math.floor(st / DAY) === Math.floor(base / DAY) && st >= base + 30 * 60e3) today = { sess, st };
  }
  if (today) return book(today.sess, today.st);
  return { added_ist: added, queued: 'yes', source: 'queue' };
}
let day = Math.floor(base / DAY) * DAY;
let start = 0, msg3 = 0, weekend = false;
for (let i = 0; i < 8; i++) {
  weekend = new Date(day).getUTCDay() === 0; // Sunday 3 PM; Mon–Sat 8 PM
  start = day + (weekend ? 15 : 20) * H;
  msg3 = day + (weekend ? 14 : 19) * H;
  if (i > 0 || base < day + (weekend ? 12 : 14) * H) break; // before today's cutoff, or the next day
  day += DAY;
}
return {
  added_ist: added,
  date_text: dateText(start),
  time_text: weekend ? '3:00 PM IST' : '8:00 PM IST',
  phrase: weekend ? 'this afternoon at 3:00 PM' : 'coming up tonight at 8:00 PM',
  start_iso: ist(start),
  msg3_iso: ist(msg3),
  checkin_iso: ist(day + DAY + 7 * H),
  link: mainLink,
  source: 'built_in',
};`;

// When the next nurture step happens: the first send at the next 11 AM at
// least `firstH` hours away; after a send, `everyDays` days on at 11 AM;
// after the last send, the next 11 AM at least 12h later (CLOSED-LOST).
// Retries of a failed send stop at 9 PM that day.
export const nurtureSlotCode = (stage: string, everyDays = 3, firstH = 0, spreadMin = NURTURE_SPREAD_MIN) => `${CLOCK}
const sent = Boolean(nodes['${stage}_send']);
const lp = nodes['loop_${stage}'];
const last = Boolean(lp && typeof lp.index === 'number' && typeof lp.total === 'number' && lp.index >= lp.total - 1);
// firstH has a 1h grace: ticks run seconds late, so "24h later" must still hit tomorrow's 11 AM.
const from = NOW + (!sent ? ${Math.max(0, firstH - 1)} * H : last ? 12 * H : ${(everyDays - 1) * 24 + 12} * H) + IST; // IST wall clock as plain ms
// Each lead gets a fixed minute in the ${spreadMin} minutes from 11:00 (spreads the database load).
const key = String((contact && (contact.id || contact.phone)) || '');
let hh = 0;
for (let i = 0; i < key.length; i++) hh = (hh * 31 + key.charCodeAt(i)) >>> 0;
const OFF = (hh % ${Math.max(1, spreadMin)}) * 60e3;
let day0 = Math.floor(from / DAY) * DAY;
if (day0 + ${NURTURE_HOUR} * H + OFF < from) day0 += DAY;
const at = day0 + ${NURTURE_HOUR} * H + OFF;
return {
  at: new Date(at - IST).toISOString(),
  retry_until: new Date(day0 + ${DAY_END_HOUR} * H - IST).toISOString(),
  final: sent && last ? 'yes' : 'no',
};`;

// Payment nudge plan, from the moment the payment link went out (right
// after the lead's reply, so the 24-hour window ends ~24h from now).
// One nudge ("Have you paid?") ~16h after the link, moved out of 9 PM–9 AM;
// skipped if that lands within 30 min of the window closing.
// A run that was already waiting for nudge 1 before this version has
// no plan: it plans as if the link went out 6 hours ago.
export const paymentPlanCode = `${CLOCK}
const M = 60e3;
const BASE = vars.pay_late === 'yes' && !nodes.pay_plan ? NOW - 6 * H : NOW;
const daytime = (t) => {
  const ist = t + IST, d = Math.floor(ist / DAY) * DAY, h = (ist - d) / H;
  if (h < ${DAY_START_HOUR}) return d + ${DAY_START_HOUR} * H - IST;
  if (h >= ${DAY_END_HOUR}) return d + DAY + ${DAY_START_HOUR} * H - IST;
  return t;
};
const end = BASE + 24 * H, latest = end - 30 * M;
const n1 = daytime(BASE + 16 * H), n1ok = n1 <= latest;
const n2 = end, n2ok = false; // one nudge only (Dec 2026)
const iso = (t) => new Date(t).toISOString();
return {
  n1_ok: n1ok ? 'yes' : 'no',
  n1_iso: iso(n1),
  n2_ok: n2ok ? 'yes' : 'no',
  n2_iso: iso(n2),
  end_iso: iso(end),
  step1_iso: iso(n1ok ? n1 : n2ok ? n2 : end),
  step2_iso: iso(n2ok ? n2 : end),
};`;

// Testimonial reminder: a free message, so it must go out inside the 24-hour
// window, which opens with the lead asking for the testimonials (now). ~20h
// later; if that is night (9 PM–9 AM), at 9 AM when the window is still open
// then, else at 8:30 PM the evening before.
export const testimonialPlanCode = `${CLOCK}
const t = NOW + 20 * H + IST; // IST wall clock as plain ms
const d = Math.floor(t / DAY) * DAY, h = (t - d) / H;
const latest = NOW + 23.5 * H + IST;
const EVENING = ${DAY_END_HOUR - 0.5} * H, MORNING = ${DAY_START_HOUR} * H;
let at = t;
if (h >= ${DAY_END_HOUR}) at = d + DAY + MORNING <= latest ? d + DAY + MORNING : d + EVENING;
else if (h < ${DAY_START_HOUR}) at = d + MORNING <= latest ? d + MORNING : d - DAY + EVENING;
return { at: new Date(at - IST).toISOString() };`;

// Plans the next testimonial videos for this lead. First visit: 3 from the
// smallest 4; every later "Yes, show more": the next one, smallest first.
// Remembers what was sent in its own output (nodes.testimonials).
export { TESTIMONIAL_VIDEOS };
export const testimonialVideosCode = `const V = ${JSON.stringify(TESTIMONIAL_VIDEOS.map((x) => ({ n: x.name, u: x.url })))};
const prev = ($input.nodes && $input.nodes.testimonials) || null;
let order = prev && Array.isArray(prev.order) ? prev.order : null;
let done = prev && Number(prev.done) ? Number(prev.done) : 0;
if (!order) {
  const isPart2 = (i) => /part 2/i.test(V[i].n);
  const pool = [], rest = [];
  for (let i = 0; i < V.length; i++) (pool.length < ${TESTIMONIAL_POOL} && !isPart2(i) ? pool : rest).push(i);
  const key = String(($input.contact && ($input.contact.id || $input.contact.phone)) || $input.now || '');
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619) >>> 0;
  for (let i = pool.length - 1; i > 0; i--) { h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0; const j = h % (i + 1); const t = pool[i]; pool[i] = pool[j]; pool[j] = t; }
  // part 2 right after its part 1
  const tail = rest.filter((i) => !isPart2(i)), p2 = rest.filter(isPart2);
  for (const i of p2) { const base = V[i].n.replace(/ \\(part 2\\)/i, ''); const at = tail.findIndex((k) => V[k].n.indexOf(base) === 0); tail.splice(at < 0 ? tail.length : at + 1, 0, i); }
  order = pool.slice(0, ${TESTIMONIAL_FIRST}).concat(pool.slice(${TESTIMONIAL_FIRST}), tail);
}
const take = done === 0 ? ${TESTIMONIAL_FIRST} : 1;
const now = order.slice(done, done + take);
done += now.length;
// The "more" button alternates its label: two taps in a row are two choices,
// not one repeated (the engine ignores the same choice within 3 minutes).
const out = { order, done, n: now.length, left: order.length - done, more: done % 2 ? 'Yes, show more' : 'Show next video' };
now.forEach((i, k) => { out['v' + (k + 1)] = V[i].u; out['c' + (k + 1)] = '⭐ ' + V[i].n; });
return out;`;

export function buildJourney(tag: TagIds, ownerUserId: string, opts: { nurtureSpreadMin?: number } = {}): JourneyGraph {
  const nodes: JourneyNode[] = [];
  const add = <T extends JourneyNodeType>(id: string, type: T, label: string, config: NodeConfigs[T], next: Record<string, string> = {}) =>
    nodes.push({ id, type, label, config, next, position: { x: 0, y: 0 } } as JourneyNode);
  const tpl = (name: string, params: string[], retry_until?: string) => ({
    template_name: name,
    language: 'en_US',
    params,
    ...(retry_until ? { retry_until } : {}),
  });
  const NAME = '{{ contact.name | default:"there" }}';
  const S = (f: string) => `{{ nodes.schedule.${f} }}`;
  // The session's own link (Webinar Schedule) — the main link otherwise.
  const LINK = '{{ nodes.schedule.link }}';
  const lc = '{{ reply.text | lower | trim }}';
  const isYes = (left: string) => ({ kind: 'expression' as const, left, op: 'equals' as const, right: 'yes' });
  // Missing value (a run from before this version) counts as "go ahead".
  const notNo = (left: string) => ({ kind: 'expression' as const, left, op: 'not_equals' as const, right: 'no' });

  // ---------- Registration → Msg 1 → reminder (1h before) → 7 AM check-in ----------
  // Global overrides: STOP always ends the run (engine); paid / manually_closed
  // (kill switch) end it via exit tags.
  add('trigger', 'trigger', 'Contact added (API)', {
    trigger_type: 'contact_created',
    contact_source: 'api',
    // 'customer' = any payment (advance too): a buyer gets no more sales messages.
    // 'payment_screenshot' = sent a payment receipt (src/lib/payments/screenshot.ts): stop while the team verifies.
    exit_tag_ids: [tag.paid, tag.manually_closed, tag.customer, tag.payment_screenshot],
    // Callback follow-ups (Callbacks page): "No answer" → cb_missed; 2nd
    // "No answer", "Back to nurture" or 48h without action → Stage C.
    callback_missed_node: 'cb_missed',
    callback_return_node: 'cb_after',
    callback_no_answer_limit: CALLBACK_NO_ANSWER_LIMIT,
    // Leads go back to nurture only when the team clicks "Back to nurture".
    callback_auto_return: false,
    // A closed-lost lead writes back → team notified, menu again.
    revive_tag_id: tag.closed_lost,
    revive_node: 'revived',
    session_moved_node: 'session_moved',
  }, { next: 'settings' });
  add('settings', 'set_variable', 'Settings (edit me)', {
    assignments: [
      { key: 'webinar_link', value: 'https://PASTE-WEBINAR-LINK' },
      { key: 'payment_link', value: 'https://PASTE-PAYMENT-LINK' },
      { key: 'testimonials_text', value: 'PASTE 2–3 TESTIMONIALS HERE' },
      { key: 'faq_text', value: 'PASTE FAQ ANSWERS HERE' },
    ],
  }, { next: 'nurture_days' });
  add('nurture_days', 'code', 'Nurture days (loop items; each stage caps its sends)', { code: 'return [1, 2, 3, 4, 5, 6, 7, 8];' }, { success: 'schedule' });
  add('schedule', 'code', 'Webinar schedule (IST)', { code: scheduleCode(false) }, { success: 'is_queued' });
  // No session to book yet (rule 4 in scheduleCode): wait silently — no
  // message — and look again every 15 min until the admin adds one.
  add('is_queued', 'condition', 'Waiting for a session?', isYes(S('queued')), { yes: 'queue_mark', no: 'is_moved' });
  add('queue_mark', 'set_variable', 'Queued for the next session', { assignments: [{ key: 'queued', value: 'yes' }] }, { next: 'wait_session' });
  add('wait_session', 'wait', 'Waiting for the next session to be scheduled', { amount: 15, unit: 'minutes' }, { next: 'schedule' });
  // Webinar Schedule page cancelled / moved the lead's session: the API
  // resumes their run at 'session_moved' → next session → "session
  // changed" message → reminders for the new date.
  add('session_moved', 'set_variable', 'Session cancelled / moved', {
    assignments: [{ key: 'moved', value: 'yes' }, { key: 'reschedule', value: 'yes' }],
  }, { next: 'schedule' });
  add('is_moved', 'condition', 'Session changed?', isYes('{{ vars.moved }}'), { yes: 't6_changed', no: 'is_reinvite' });
  add('t6_changed', 'send_template', 'Session changed (new date)',
    tpl('sg_webinar_session_changed', [NAME, S('date_text'), S('time_text'), LINK], S('start_iso')), { next: 'clear_moved' });
  add('clear_moved', 'set_variable', 'Clear "moved"', { assignments: [{ key: 'moved', value: 'no' }, { key: 'move_target', value: '' }] }, { next: 'wait_msg3' });
  add('is_reinvite', 'condition', 'Re-invite?', isYes('{{ vars.reschedule }}'), { yes: 't4_reinvite', no: 't1_confirm' });
  add('t1_confirm', 'send_template', 'Msg 1 Confirmation + webinar link',
    tpl('sg_registration_confirmed', [NAME, S('date_text'), S('time_text'), LINK], S('start_iso')), { next: 'tag_registered' });
  add('tag_registered', 'add_tag', 'Tag: webinar_registered', { tag_id: tag.webinar_registered }, { next: 'wait_msg3' });
  // Only ever sent because the lead ASKED for the next session (button,
  // menu number or a typed request) — Utility "as requested". There is no
  // automatic re-invite: unrequested invites are promotional (Meta policy).
  add('t4_reinvite', 'send_template', 'Next webinar link (asked for, Utility)',
    tpl('sg_webinar_session_rebooked', [NAME, S('date_text'), S('time_text'), LINK], S('start_iso')), { next: 'wait_msg3' });
  // The only reminder: 1 hour before the session. (The 2 PM / 11 AM
  // "Msg 2" reminder was removed in Dec 2026 to save cost; runs parked on
  // it are moved here by seed-journey.ts.)
  add('wait_msg3', 'wait', 'Wait until the reminder (7 PM / 2 PM)', { amount: 1, unit: 'hours', until: S('msg3_iso') }, { next: 't2_msg3' });
  add('t2_msg3', 'send_template', 'Reminder: starting in 1 hour',
    tpl('sg_webinar_session_reminder', [NAME, 'starting in 1 hour', S('date_text'), S('time_text'), LINK], S('start_iso')), { next: 'wait_checkin' });
  add('wait_checkin', 'wait', 'Wait until 7 AM next day', { amount: 12, unit: 'hours', until: S('checkin_iso') }, { next: 'checkin_v2' });
  // The check-in text changed on 15 Dec 2026 (1 Ready to Join · 2 Testimonials ·
  // 3 Missed it · 4 Call me). Runs mark which text they were sent, so a lead
  // who got the old text (1 attended · 2 missed · 3 question · 4 call) is
  // still answered by the old numbers.
  add('checkin_v2', 'set_variable', 'Check-in text: new numbers', { assignments: [{ key: 'checkin_menu', value: 'v2' }] }, { next: 't3_checkin' });
  // Utility check-in (cheaper, and not blocked by Meta's per-user marketing
  // cap): "how did the webinar go?". Any tap opens the 24h window, so the
  // sales options follow as a free message (next_steps), not a marketing template.
  add('t3_checkin', 'send_template', 'Post-webinar follow-up (utility)', tpl(CHECKIN_TEMPLATE, [NAME, S('date_text')]), { next: 'reply_checkin' });
  // late_taps: a check-in button tapped after the run moved on (e.g. two
  // buttons back to back) resumes here, so every tap gets its reply.
  add('reply_checkin', 'wait_for_reply', 'Wait for follow-up reply', { amount: 24, unit: 'hours', late_taps: true }, { replied: 'mark_checkin', timeout: 'silent_check' });
  add('mark_checkin', 'set_variable', 'Mark: answered the follow-up', { assignments: [{ key: 'menu_replied', value: 'yes' }] }, { next: 'checkin_pick' });
  // Also understands the old check-in's buttons (late taps on earlier runs).
  // Plain cases (no regex) so every app version reads them. Typed numbers
  // follow the template body; the approved template's buttons are
  // Ready to Join / Want to see testimonials / Couldn't attend / Request a callback.
  add('checkin_pick', 'switch', 'Follow-up choice', { value: '{{ vars.checkin_menu | default:"v1" }}|{{ reply.text | lower | trim }}', cases: [
    // New text (v2): 1 Ready to Join · 2 Testimonials · 3 Missed it · 4 Call me
    { op: 'starts_with', value: 'v2|1', label: '1 Ready to Join' },
    { op: 'starts_with', value: 'v2|2', label: '2 Want to see testimonials' },
    { op: 'starts_with', value: 'v2|3', label: '3 I missed it' },
    { op: 'starts_with', value: 'v2|4', label: '4 Please call me' },
    // Old text (v1): 1 attended · 2 missed · 3 question · 4 call
    { op: 'starts_with', value: 'v1|1', label: '1 I attended (old text)' },
    { op: 'starts_with', value: 'v1|2', label: '2 I missed it (old text)' },
    { op: 'starts_with', value: 'v1|3', label: '3 I have a question (old text)' },
    { op: 'starts_with', value: 'v1|4', label: '4 Please call me (old text)' },
  ] }, {
    case_0: 'pay_link', case_1: 'testimonials', case_2: 'set_reschedule', case_3: 'callback_on',
    case_4: 'next_steps', case_5: 'set_reschedule', case_6: 'faq', case_7: 'callback_on',
    default: 'checkin_words',
  });
  // Buttons and typed words (same for both texts).
  add('checkin_words', 'switch', 'Follow-up choice (buttons / words)', { value: lc, cases: [
    { op: 'contains', value: 'attended', label: 'I attended' },
    { op: 'contains', value: 'attend', label: "Couldn't attend" },
    { op: 'contains', value: 'question', label: 'I have a question' },
    { op: 'contains', value: 'call', label: 'Request a callback' },
    { op: 'contains', value: 'join', label: 'Ready to Join' },
    { op: 'contains', value: 'testimon', label: 'Want to see testimonials' },
  ] }, {
    case_0: 'next_steps', case_1: 'set_reschedule', case_2: 'faq', case_3: 'callback_on', case_4: 'pay_link', case_5: 'testimonials',
    default: 'checkin_more',
  });
  // Typed requests for the next session ("I missed it", "next webinar
  // date?") — the only way a lead gets a new session invite (no automatic
  // re-invite). A switch's default chain is also read by isMenuChoice.
  add('checkin_more', 'switch', 'Asked for the next session?', { value: lc, cases: [
    { op: 'contains', value: 'miss', label: 'I missed it' },
    { op: 'contains', value: 'next session', label: 'Next session' },
    { op: 'contains', value: 'next webinar', label: 'Next webinar' },
    { op: 'contains', value: 'another session', label: 'Another session' },
  ] }, { case_0: 'set_reschedule', case_1: 'set_reschedule', case_2: 'set_reschedule', case_3: 'set_reschedule', default: 'checkin_retry' });
  add('checkin_retry', 'send_text', 'Ask for 1-4', { text: 'Please reply with 1, 2, 3 or 4 so we can help you. 🙏' }, { next: 'reply_checkin' });
  // Attended -> the sales options as a free in-window message; the buttons
  // feed the conversion menu below (join / testimon / call).
  add('next_steps', 'send_buttons', 'Attended: what next? (free message)', {
    text: `Great to hear, ${NAME}! 🎉\n\nWhat would you like to do next?`,
    buttons: [{ title: 'Ready to Join' }, { title: 'See testimonials' }, { title: 'Request a callback' }],
  }, { next: 'reply_menu' });
  add('reply_menu', 'wait_for_reply', 'Wait for menu reply', { amount: 24, unit: 'hours' }, { replied: 'mark_menu', timeout: 'silent_check' });

  // No response → follow-ups by where they dropped off (see the header).
  // There is NO automatic re-invite (Meta policy, Dec 2026): the next
  // session goes out only when the lead asks for it ("I missed it", menu 3,
  // a typed request). Never replied → the short Stage A (2 follow-ups, which
  // carry the next webinar date); replied before → Stage B / C.
  add('silent_check', 'condition', 'Replied since registering?', { kind: 'replied', since: 'start' }, { yes: 'menu_cold', no: 'a_slot' });
  add('menu_cold', 'condition', 'Answered the menu before?', isYes('{{ vars.menu_replied }}'), { yes: 'c_slot', no: 'ever_replied' });
  add('ever_replied', 'condition', 'Replied since registering?', { kind: 'replied', since: 'start' }, { yes: 'b_slot', no: 'a_slot' });

  // ---------- Conversion menu (typed 1–4 or the template's buttons) ----------
  add('mark_menu', 'set_variable', 'Mark: answered the menu', { assignments: [{ key: 'menu_replied', value: 'yes' }] }, { next: 'menu' });
  const MENU_CASES: NodeConfigs['switch']['cases'] = [
    { op: 'starts_with', value: '1', label: '1 Join' },
    { op: 'contains', value: 'join', label: 'Ready to Join' },
    { op: 'starts_with', value: '2', label: '2 Success stories' },
    { op: 'contains', value: 'testimon', label: 'Testimonials' },
    { op: 'starts_with', value: '3', label: '3 Next session' },
    { op: 'contains', value: 'attend', label: "Couldn't attend" },
    { op: 'starts_with', value: '4', label: '4 Callback' },
    { op: 'contains', value: 'call', label: 'Request a callback' },
    { op: 'contains', value: 'question', label: 'Questions' },
  ];
  const menuNext = (fallback: string) => ({
    case_0: 'pay_link', case_1: 'pay_link',
    case_2: 'testimonials', case_3: 'testimonials',
    case_4: 'set_reschedule', case_5: 'set_reschedule',
    case_6: 'callback_on', case_7: 'callback_on', case_8: 'faq',
    default: fallback,
  });
  add('menu', 'switch', 'Menu choice', { value: lc, cases: MENU_CASES }, menuNext('menu_retry'));
  // Closed-lost lead wrote back (journey restarted here; their message is
  // {{ reply.text }}): a menu choice goes straight through, anything else
  // gets the menu again. Quiet again → Stage C → closed-lost later.
  add('revived', 'set_variable', 'Lost lead wrote back', { assignments: [{ key: 'revived', value: 'yes' }, { key: 'menu_replied', value: 'yes' }] }, { next: 'revive_pick' });
  add('revive_pick', 'switch', 'Their message a menu choice?', { value: lc, cases: MENU_CASES }, menuNext('revive_menu'));
  add('revive_menu', 'send_text', 'Welcome back + menu', {
    text: `Welcome back, ${NAME}! 👋 Great to hear from you.\n\nReply with:\n1️⃣ Join Revibe today (Get the payment link)\n2️⃣ See real success stories\n3️⃣ Get the next webinar session\n4️⃣ Request a callback from my team\n\n— Swapnil Gautam`,
  }, { next: 'reply_menu' });
  add('menu_retry', 'send_text', 'Ask for 1–4', { text: 'Please reply with 1, 2, 3 or 4 so I can help you with your next step. 🙏' }, { next: 'reply_menu' });

  // Payment link → one daytime "Have you paid?" nudge inside the 24-hour
  // window → Stage D nurture. Payment received = tag "paid" → the run stops (WON).
  // Only reached when the customer chose to join → always sent (on_request),
  // even after an earlier link for this engagement.
  add('pay_link', 'send_text', 'Send payment link', {
    text: `Great decision, ${NAME}! 🎉\n\nHere's your link to join Revibe:\n{{ vars.payment_link }}\n\nReply here if you have any questions.\n\n— Swapnil Gautam`,
    on_request: true,
  }, { next: 'tag_paylink' });
  add('tag_paylink', 'add_tag', 'Tag: payment_link_sent', { tag_id: tag.payment_link_sent }, { next: 'pay_plan' });
  // A plan error falls back to the plain checks below (window guard still applies).
  add('pay_plan', 'code', 'Plan nudges (daytime, inside 24h)', { code: paymentPlanCode }, { success: 'reply_pay', error: 'pay_n1_due' });
  add('reply_pay', 'wait_for_reply', 'Wait until the nudge', { amount: 6, unit: 'hours', until: '{{ nodes.pay_plan.step1_iso }}' }, { replied: 'pay_reply', timeout: 'pay_has_plan' });
  // Runs that were already waiting here before this version have no plan yet.
  add('pay_has_plan', 'condition', 'Nudge plan made?', { kind: 'expression', left: '{{ nodes.pay_plan.end_iso }}', op: 'not_empty', right: '' }, { yes: 'pay_n1_due', no: 'pay_late' });
  add('pay_late', 'set_variable', 'Plan for an older run', { assignments: [{ key: 'pay_late', value: 'yes' }] }, { next: 'pay_plan' });
  add('pay_n1_due', 'condition', 'Nudge fits the window?', notNo('{{ nodes.pay_plan.n1_ok }}'), { yes: 'pay_n1_open', no: 'd_slot' });
  add('pay_n1_open', 'condition', '24h window still open?', { kind: 'window_open' }, { yes: 'pay_nudge', no: 'd_slot' });
  // ~16h after the link: a free message asking whether they paid. Some leads
  // read "Ready to Join" as joining the webinar again, so it says this is
  // the Revibe program. No link inside — "Send payment link" asks for it.
  add('pay_nudge', 'send_buttons', 'Payment nudge: have you paid?', {
    text: `Hi ${NAME} 😊 Just checking — have you completed your *Revibe program* enrollment?\n\n_(This is for joining the program, not the webinar.)_\n\n— Swapnil Gautam`,
    buttons: [{ title: "Yes, I've paid" }, { title: 'Send payment link' }, { title: 'I have a question' }],
  }, { next: 'reply_nudge' });
  add('reply_nudge', 'wait_for_reply', 'Wait until 24h after the link', { amount: 8, unit: 'hours', until: '{{ nodes.pay_plan.end_iso }}' }, { replied: 'nudge_pick', timeout: 'd_slot' });
  add('nudge_pick', 'switch', 'Nudge reply', {
    value: lc,
    cases: [
      { op: 'equals', value: "yes, i've paid", label: "Yes, I've paid" },
      { op: 'contains', value: 'not paid', label: 'Not paid yet' },
      { op: 'contains', value: 'payment link', label: 'Send payment link' },
      { op: 'contains', value: 'question', label: 'I have a question' },
      { op: 'contains', value: 'paid', label: 'Paid (typed)' },
    ],
  }, { case_0: 'paid_ack', case_1: 'pay_link', case_2: 'pay_link', case_3: 'faq', case_4: 'paid_ack', default: 'pay_reply' });
  // "Paid": ask for the screenshot (the screenshot check then stops the run
  // and tells the team) and hand the lead to their caller to verify — no
  // more automatic sales messages.
  add('paid_ack', 'send_text', 'Paid → ask for the screenshot', {
    text: `Thank you, ${NAME}! 🙏\n\nPlease share your payment screenshot here, and our team will confirm your enrollment shortly.\n\n— Swapnil Gautam`,
  }, { next: 'paid_team' });
  add('paid_team', 'condition', 'Callback requests on?', { kind: 'feature_enabled', feature: 'callbacks' }, { yes: 'paid_verify', no: 'paid_assign' });
  add('paid_verify', 'add_tag', 'Caller verifies the payment (callback request)', { tag_id: tag.callback_requested }, { next: 'reply_paid' });
  add('paid_assign', 'conversation', 'Assign Swapnil to verify the payment', { action: 'assign', user_id: ownerUserId }, { next: 'reply_paid' });
  add('reply_paid', 'wait_for_reply', 'Wait 48h after "paid"', { amount: 48, unit: 'hours' }, { replied: 'pay_reply', timeout: 'end' });
  add('pay_reply', 'switch', 'Payment reply', {
    value: lc,
    cases: [
      { op: 'contains', value: 'not proceed', label: 'Not proceeding' },
      { op: 'contains', value: 'complete payment', label: 'Complete payment' },
      { op: 'contains', value: 'join', label: 'Join' },
      // Another check-in button tapped right after "Ready to Join".
      { op: 'contains', value: 'testimon', label: 'Testimonials' },
      { op: 'contains', value: 'attend', label: "Couldn't attend" },
      { op: 'contains', value: 'call', label: 'Request a callback' },
    ],
  }, { case_0: 'tag_closed', case_1: 'pay_link', case_2: 'pay_link', case_3: 'testimonials', case_4: 'set_reschedule', case_5: 'callback_on', default: 'faq' });
  // FAQ answers are deliberately neutral: no results, guarantees, medical
  // or programme claims, and never a request for reports or photos —
  // every answer steers to a call with the team (WhatsApp policy).
  // FAQ ("I Have a Question" / "I Have Some Questions" buttons, or any
  // unrecognised reply in the payment stages): the top 5 questions from
  // "Revibe WhatsApp Bot FAQs"; the lead replies 1–5 and gets the answer,
  // 6 = talk to the team. Quiet for 24h → back to their nurture.
  add('faq', 'send_text', 'FAQ menu (top 5)', {
    text: `Happy to help, ${NAME}! 😊 Here are the questions people ask us most:\n\n1️⃣ How does the Revibe program work?\n2️⃣ What is the program fee?\n3️⃣ How much weight can I lose?\n4️⃣ Will I have to follow a strict diet?\n5️⃣ Are the workouts live or recorded?\n6️⃣ Talk to our team\n\nJust reply with the number (1–6).`,
  }, { next: 'reply_faq' });
  add('reply_faq', 'wait_for_reply', 'Wait for FAQ number', { amount: 24, unit: 'hours' }, { replied: 'faq_pick', timeout: 'faq_back' });
  add('faq_pick', 'switch', 'FAQ choice', {
    value: lc,
    cases: [
      { op: 'starts_with', value: '1', label: '1 How it works' },
      { op: 'starts_with', value: '2', label: '2 Fee' },
      { op: 'starts_with', value: '3', label: '3 Weight loss' },
      { op: 'starts_with', value: '4', label: '4 Diet' },
      { op: 'starts_with', value: '5', label: '5 Workouts' },
      { op: 'starts_with', value: '6', label: '6 Team' },
      { op: 'contains', value: 'join', label: 'Join' },
      { op: 'contains', value: 'call', label: 'Callback' },
      { op: 'contains', value: 'not proceed', label: 'Not proceeding' },
    ],
  }, { case_0: 'faq_a1', case_1: 'faq_a2', case_2: 'faq_a3', case_3: 'faq_a4', case_4: 'faq_a5', case_5: 'callback_on', case_6: 'pay_link', case_7: 'callback_on', case_8: 'tag_closed', default: 'faq_retry' });
  const MORE = `\n\nReply another number (1–5) for more answers, or *6* to talk to our team. 🙏`;
  add('faq_a1', 'send_text', 'FAQ 1: how it works', {
    text: `*How does Revibe work?*\n\nEvery plan is personal, so our team explains exactly how it would work for you on a short call. Reply *6* and we will call you at a time that suits you.${MORE}`,
  }, { next: 'reply_faq' });
  add('faq_a2', 'send_text', 'FAQ 2: fee', {
    text: `*What is the program fee?*\n\nThe fee depends on the plan that suits you. Our team will share all the details on a call. Reply *6* and we will call you.${MORE}`,
  }, { next: 'reply_faq' });
  add('faq_a3', 'send_text', 'FAQ 3: weight loss', {
    text: `*How much weight can I lose?*\n\nResults are different for every person, so we do not promise a number. Our team will talk through your goals with you on a call. Reply *6* and we will call you.${MORE}`,
  }, { next: 'reply_faq' });
  add('faq_a4', 'send_text', 'FAQ 4: diet', {
    text: `*Will I have to follow a strict diet?*\n\nOur team will explain the food and daily-routine guidance on a call, based on your routine. Reply *6* and we will call you.${MORE}`,
  }, { next: 'reply_faq' });
  add('faq_a5', 'send_text', 'FAQ 5: workouts', {
    text: `*Are the workouts live or recorded?*\n\nOur team will explain how the sessions work on a call. Reply *6* and we will call you.${MORE}`,
  }, { next: 'reply_faq' });
  add('faq_retry', 'send_text', 'Ask for 1–6', { text: 'Please reply with a number from 1 to 6 so I can help you. 🙏' }, { next: 'reply_faq' });
  // No reply: back to their nurture (Stage D if they had the payment link).
  add('faq_back', 'condition', 'Payment link sent?', { kind: 'has_tag', tag_id: tag.payment_link_sent }, { yes: 'd_slot', no: 'c_slot' });
  add('tag_closed', 'add_tag', 'Tag: manually_closed (LOST)', { tag_id: tag.manually_closed }, { next: 'closed_msg' });
  add('closed_msg', 'send_text', 'Confirm stop', { text: `Understood, ${NAME}. I won't send further messages. Wishing you the best!\n\n— Swapnil Gautam` }, { next: 'end' });

  // Testimonials (+ disclaimer) → re-prompt: payment or callback only
  // (capped, no more testimonials) → Stage C nurture.
  // No testimonials set in Settings (empty or the "PASTE …" placeholder) →
  // never send a blank message: offer a call / joining instead.
  // Testimonial videos (free: they just tapped, so the 24h window is open).
  // 3 small ones first, then "Want to see more?" → one more per "Yes".
  add('testimonials', 'code', 'Pick testimonial videos', { code: testimonialVideosCode }, { success: 'tv_any', error: 'testi_none' });
  add('tv_any', 'condition', 'Any video left?', { kind: 'expression', left: '{{ nodes.testimonials.n }}', op: 'not_equals', right: '0' }, { yes: 'tv_1', no: 'tv_done' });
  for (const k of [1, 2, 3]) {
    add(`tv_${k}`, 'send_media', `Testimonial video ${k}`, { media_type: 'video', url: `{{ nodes.testimonials.v${k} }}`, caption: `{{ nodes.testimonials.c${k} }}` },
      { next: k < 3 ? `tv_has${k + 1}` : 'tv_pause' });
    if (k < 3) add(`tv_has${k + 1}`, 'condition', `Video ${k + 1} planned?`, { kind: 'expression', left: `{{ nodes.testimonials.v${k + 1} }}`, op: 'not_empty', right: '' }, { yes: `tv_${k + 1}`, no: 'tv_pause' });
  }
  // Videos reach the phone later than text (WhatsApp fetches each file first):
  // give them a minute so "Want to see more?" never arrives before them.
  add('tv_pause', 'wait', 'Let the videos arrive (1 min)', { amount: 1, unit: 'minutes' }, { next: 'tv_more_q' });
  add('tv_more_q', 'condition', 'More videos left?', { kind: 'expression', left: '{{ nodes.testimonials.left }}', op: 'not_equals', right: '0' }, { yes: 'tv_more', no: 'tv_done' });
  add('tv_more', 'send_buttons', 'Want to see more?', {
    text: 'Want to see more success stories? 😊\n\n_Results may vary from person to person._',
    buttons: [{ title: '{{ nodes.testimonials.more }}' }, { title: 'Ready to Join' }, { title: 'Talk to my team' }],
  }, { next: 'testi_plan' });
  add('tv_done', 'send_buttons', 'All videos seen', {
    text: `That's all our stories for now, ${NAME} 😊\n\nReady to start your own journey?\n\n_Results may vary from person to person._`,
    buttons: [{ title: 'Ready to Join' }, { title: 'Talk to my team' }],
  }, { next: 'testi_plan' });
  add('testi_plan', 'code', 'Plan reminder (daytime, inside 24h)', { code: testimonialPlanCode }, { success: 'reply_testi', error: 'reply_testi' });
  add('testi_none', 'send_buttons', 'No testimonials set: offer a call', {
    text: `Thank you for your interest, ${NAME}! 🙏\n\nOur team would love to share real success stories with you personally on a quick call.`,
    buttons: [{ title: 'Request a callback' }, { title: 'Ready to Join' }],
  }, { next: 'reply_testi_none' });
  add('reply_testi_none', 'wait_for_reply', 'Wait 24h after the call offer', { amount: 24, unit: 'hours' }, { replied: 't5_menu', timeout: 'c_slot' });
  add('reply_testi', 'wait_for_reply', 'Wait ~20h after testimonials', { amount: 20, unit: 'hours', until: '{{ nodes.testi_plan.at }}' }, { replied: 't5_menu', timeout: 't5_open' });
  // A free message with buttons, not a Marketing template: Meta blocked 4 in
  // 10 of those (131049). Window closed → no reminder, on to Stage C.
  add('t5_open', 'condition', '24h window still open?', { kind: 'window_open' }, { yes: 't5_reprompt', no: 'c_slot' });
  add('t5_reprompt', 'send_buttons', 'Re-prompt: payment or callback', {
    text: `Hi ${NAME},\n\nYou’ve seen what’s possible through our members’ transformations. Now it’s your turn. 💪\n\nWould you like to join the program, or talk to my team first?\n\n— Swapnil Gautam`,
    buttons: [{ title: 'Ready to Join' }, { title: 'Talk to my team' }],
  }, { next: 'reply_t5' });
  add('reply_t5', 'wait_for_reply', 'Wait 48h after re-prompt', { amount: 48, unit: 'hours' }, { replied: 't5_menu', timeout: 'c_slot' });
  add('t5_menu', 'switch', 'Payment or callback', {
    value: lc,
    cases: [
      { op: 'starts_with', value: '1', label: '1 Join' },
      { op: 'contains', value: 'join', label: 'Ready to Join' },
      { op: 'starts_with', value: '2', label: '2 Callback' },
      { op: 'contains', value: 'call', label: 'Request Callback' },
      { op: 'contains', value: 'talk', label: 'Talk to team' },
      { op: 'contains', value: 'show more', label: 'Yes, show more' },
      { op: 'contains', value: 'next video', label: 'Show next video' },
      // Another check-in button tapped right after "Want to see testimonials".
      { op: 'contains', value: 'attend', label: "Couldn't attend" },
    ],
  }, { case_0: 'pay_link', case_1: 'pay_link', case_2: 'callback_on', case_3: 'callback_on', case_4: 'callback_on', case_5: 'testimonials', case_6: 'tv_again', case_7: 'set_reschedule', default: 't5_retry' });
  add('tv_again', 'condition', 'Next video (alternate button)', { kind: 'expression', left: 'yes', op: 'equals', right: 'yes' }, { yes: 'testimonials', no: 'testimonials' });
  add('t5_retry', 'send_text', 'Ask for 1–2', { text: 'Please reply 1 to join Revibe or 2 to request a callback from my team. 🙏' }, { next: 'reply_t5' });

  // Attend again → next webinar link → reminder loop.
  add('set_reschedule', 'set_variable', 'Mark re-invite', { assignments: [{ key: 'reschedule', value: 'yes' }] }, { next: 'schedule' });

  // Request callback → human handoff (automation stops; sales marks paid / lost).
  // Callback requests switched off for the account (system admin) → no
  // request would open, so skip the tag and hand straight to Swapnil.
  add('callback_on', 'condition', 'Callback requests on?', { kind: 'feature_enabled', feature: 'callbacks' }, { yes: 'tag_callback', no: 'assign_owner' });
  // Callback requests on: the Callbacks page + callers handle it and the chat
  // stays unassigned, so the AI agent keeps answering their questions.
  add('tag_callback', 'add_tag', 'Tag: callback_requested', { tag_id: tag.callback_requested }, { next: 'callback_msg' });
  add('assign_owner', 'conversation', 'Human handoff (assign Swapnil)', { action: 'assign', user_id: ownerUserId }, { next: 'callback_msg' });
  add('callback_msg', 'send_text', 'Confirm callback', { text: `Thank you, ${NAME}! 🙏 My team will call you shortly.` }, { next: 'cb_after' });

  // After a callback step the journey goes on (it ends only when they pay,
  // close, or the 15-day nurture runs out): back to their webinar
  // reminders if the session is still ahead, otherwise into nurture —
  // Stage D if they already have the payment link, else Stage C.
  add('cb_after', 'code', 'After callback: reminders or nurture?', {
    code: `${CLOCK}
const s = (nodes && nodes.schedule) || {};
const t = (x) => Date.parse(x || '') || 0;
if (NOW < t(s.msg3_iso)) return { route: 'msg3' };
if (NOW < t(s.checkin_iso)) return { route: 'checkin' };
return { route: 'nurture' };`,
  }, { success: 'cb_route', error: 'faq_back' });
  add('cb_route', 'switch', 'Back to reminders or nurture', {
    value: '{{ nodes.cb_after.route }}',
    cases: [
      { op: 'equals', value: 'msg3', label: 'Reminder ahead' },
      { op: 'equals', value: 'checkin', label: 'Check-in ahead' },
    ],
  }, { case_0: 'wait_msg3', case_1: 'wait_checkin', default: 'faq_back' });

  // Callback not answered (started from the Callbacks page): tell them we
  // tried. "Call me again" → back to the team; "Not now" → Stage C
  // nurture; anything else → the conversion menu. No reply → the
  // request stays with the team (2nd "No answer" / 48h → Stage C).
  add('cb_missed', 'send_template', 'We tried calling you', tpl('sg_callback_missed', [NAME]), { next: 'cb_wait' });
  add('cb_wait', 'wait_for_reply', 'Wait 24h for a reply', { amount: 24, unit: 'hours' }, { replied: 'cb_reply', timeout: 'cb_after' });
  add('cb_reply', 'switch', 'Reply to "we tried calling"', {
    value: lc,
    cases: [
      { op: 'contains', value: 'not now', label: 'Not now' },
      { op: 'contains', value: 'call', label: 'Call me again' },
    ],
  }, { case_0: 'cb_notnow', case_1: 'callback_on', default: 'mark_menu' });
  // "Not now": never leave them without an answer — ask when to call. Their
  // reply ("tomorrow 5 pm") goes to the AI + the callback detector, which
  // saves the time on the request; meanwhile reminders / nurture go on.
  add('cb_notnow', 'send_text', 'Not now → ask for a better time', {
    text: `No problem, ${NAME}! 😊 When would be a good time for our team to call you?\n\nJust reply with a day and time (for example: tomorrow 5 PM).`,
  }, { next: 'cb_after' });

  // ---------- Nurture (11 AM IST, Meta-quality limits) → CLOSED-LOST ----------
  //   x_slot → x_wait (until the slot; a reply leaves the nurture)
  //     → x_final? yes → loop_x (done) → closed_lost
  //     → x_engaged → x_rested → [a_next] → loop_x: each → x_send → x_slot …
  // Meta quality rules for every nurture send (Marketing):
  //   * `${key}_engaged`: the last 2 marketing messages since the lead's
  //     last reply were refused or never read → stop and close the lead.
  //   * `${key}_rested`: a check-in or follow-up reached them in the last
  //     72h → skip today's send (at least 72h between follow-ups). Stage A
  //     (the check-in re-send) has this check too.
  // The checks run BEFORE the loop counts a send, so a skipped day (rested,
  // or no session scheduled yet) never uses up one of the stage's sends.
  const stage = (key: string, label: string, template: string, params: string[], onReply: string, pre?: string, sends = 3, everyDays = 3, firstH = 0, utility = false) => {
    add(`${key}_slot`, 'code', `Stage ${key.toUpperCase()}: next 11 AM slot`, { code: nurtureSlotCode(key, everyDays, firstH, opts.nurtureSpreadMin ?? NURTURE_SPREAD_MIN) }, { success: `${key}_wait`, error: `${key}_wait` });
    add(`${key}_wait`, 'wait_for_reply', `Stage ${key.toUpperCase()}: wait for 11 AM (or a reply)`,
      { amount: 2, unit: 'days', until: `{{ nodes.${key}_slot.at }}` }, { replied: onReply, timeout: `${key}_final` });
    // A Utility stage skips the marketing checks (not counted by Meta's marketing cap).
    add(`${key}_final`, 'condition', 'All sends done?', isYes(`{{ nodes.${key}_slot.final }}`), { yes: `loop_${key}`, no: utility ? `${key}_rested` : `${key}_engaged` });
    if (!utility) add(`${key}_engaged`, 'condition', 'Still reading our messages?', { kind: 'marketing_engaged', templates: MARKETING_TEMPLATES, limit: 2 }, { yes: `${key}_rested`, no: 'tag_lost' });
    add(`${key}_rested`, 'condition', `No follow-up in the last ${FOLLOWUP_GAP_H}h?`, { kind: 'marketing_rested', templates: [CHECKIN_TEMPLATE, ...MARKETING_TEMPLATES], hours: FOLLOWUP_GAP_H }, { yes: pre ?? `loop_${key}`, no: `${key}_slot` });
    // No session scheduled yet → skip today's nurture send (never advertise a session that doesn't exist).
    if (pre) {
      add(pre, 'code', 'Next webinar (IST)', { code: scheduleCode(true) }, { success: `${pre}_q` });
      add(`${pre}_q`, 'condition', 'Next session scheduled?', isYes(`{{ nodes.${pre}.queued }}`), { yes: `${key}_slot`, no: `loop_${key}` });
    }
    add(`loop_${key}`, 'loop', `Stage ${key.toUpperCase()} nurture (${label})`, { items: '{{ nodes.nurture_days }}', max: sends }, { each: utility ? `${key}_mark` : `${key}_send`, done: 'tag_lost' });
    // Stage A re-sends the check-in: its replies use the new check-in numbers.
    if (utility) add(`${key}_mark`, 'set_variable', 'Check-in text: new numbers', { assignments: [{ key: 'checkin_menu', value: 'v2' }] }, { next: `${key}_send` });
    add(`${key}_send`, 'send_template', template, tpl(template, params, `{{ nodes.${key}_slot.retry_until }}`), { next: `${key}_slot` });
  };
  // Stage A (never replied): no marketing. One more Utility check-in about
  // their own registration (same 4 options) at the next 11 AM ≥24h after
  // the first; a reply goes to the check-in menu ("Couldn't attend" →
  // next session, as requested). No reply → closed as lost.
  stage('a', 'pre-webinar dropout', CHECKIN_TEMPLATE, [NAME, S('date_text')], 'mark_checkin', undefined, 1, 4, 24, true);
  stage('b', 'post check-in cold', REGISTRATION_STATUS_TEMPLATE, [NAME, S('date_text')], 'mark_menu');
  stage('c', 'conversion menu cold', REGISTRATION_STATUS_TEMPLATE, [NAME, S('date_text')], 'mark_menu');
  // Testimonial Nurture (was Payment Nurture): no link in the nurture
  // itself — the template's buttons go through "Payment or callback", so
  // the link is sent only when the customer taps Join.
  stage('d', 'payment link, not paid', PAYMENT_PENDING_TEMPLATE, [NAME], 'd_reply');
  add('d_reply', 'switch', 'Stage D reply (testimonial buttons / payment)', {
    value: lc,
    cases: [
      { op: 'contains', value: 'not proceed', label: 'Not proceeding' },
      { op: 'contains', value: 'join', label: 'Ready to Join' },
      { op: 'contains', value: 'complete payment', label: 'Complete payment' },
      { op: 'starts_with', value: '1', label: '1 Join' },
      { op: 'contains', value: 'call', label: 'Request Callback' },
      { op: 'starts_with', value: '2', label: '2 Callback' },
      { op: 'contains', value: 'testimon', label: 'Testimonials' },
      { op: 'contains', value: 'attend', label: "Couldn't attend" },
    ],
  }, { case_0: 'tag_closed', case_1: 'pay_link', case_2: 'pay_link', case_3: 'pay_link', case_4: 'callback_on', case_5: 'callback_on', case_6: 'testimonials', case_7: 'set_reschedule', default: 'faq' });
  add('tag_lost', 'add_tag', 'Tag: closed_lost (nurture done / not engaging)', { tag_id: tag.closed_lost }, { next: 'end' });

  add('end', 'end', 'End', {} as NodeConfigs['end']);

  // Simple top-down layout: depth from the trigger → y, order in row → x.
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const depth = new Map<string, number>([['trigger', 0]]);
  const queue = ['trigger'];
  while (queue.length) {
    const id = queue.shift()!;
    for (const to of Object.values(byId.get(id)!.next)) {
      if (to && !depth.has(to)) {
        depth.set(to, depth.get(id)! + 1);
        queue.push(to);
      }
    }
  }
  const rows = new Map<number, number>();
  for (const n of nodes) {
    const d = depth.get(n.id) ?? 0;
    const i = rows.get(d) ?? 0;
    rows.set(d, i + 1);
    n.position = { x: i * 300, y: d * 180 };
  }
  // Typed messages that aren't a menu choice ("I joined but there was no
  // sound", "Ok") are answered by the AI agent instead of the menu / FAQ;
  // the wait goes on. Button taps and short menu replies work as before.
  for (const n of nodes) {
    if (n.type === 'wait_for_reply') (n.config as NodeConfigs['wait_for_reply']).typed = 'menu_only';
  }
  return { nodes };
}

/**
 * Where a run that is already parked on a nurture wait (from before
 * this version, timed at the old time of day) should resume: the next
 * 11 AM IST at or after 12h before its old time — about the same day,
 * now at 11 AM.
 */
export function realignedNurtureTime(oldNextRunAt: string, contactKey = ''): string | null {
  const old = Date.parse(oldNextRunAt);
  if (!Number.isFinite(old)) return null;
  const H = 3600e3, DAY = 864e5, IST = 5.5 * H;
  const from = old - 12 * H + IST;
  let day0 = Math.floor(from / DAY) * DAY;
  if (day0 + NURTURE_HOUR * H < from) day0 += DAY;
  // Same day as before; the lead's own minute in 11:00–12:59.
  return new Date(day0 + NURTURE_HOUR * H + nurtureOffsetMin(contactKey) * 60e3 - IST).toISOString();
}


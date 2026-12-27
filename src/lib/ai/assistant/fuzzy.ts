// ============================================================
// AI Assistant: understand words that aren't exact.
//
// "list of not on whatsap" → tag not_on_whatsapp, "nehaa" → Neha,
// "didnt pick" → no_answer, "26 dec" → 2026-12-26. Pure functions. When two
// answers are equally likely every one is returned, so the tool can ask.
// Never crosses a "not": "paid" is not "unpaid", "on whatsapp" is not
// "not on whatsapp".
// ============================================================

const norm = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const words = (s: string) => norm(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Words that say nothing about WHICH tag or person is meant. */
const FILLER = new Set(
  'a an the of on in for to is are was who with and me my give show list lists lead leads contact contacts people person user users customers tag tags tagged number numbers all have has whose which that data details please wale wali walo ka ki ke ko do dikhao batao'.split(' '),
);
const NEGATIONS = new Set(['not', 'no', 'non', 'without', 'nahi', 'nahin', 'dont', 'didnt', 'dint', 'didn', 'doesnt', 'isnt', 'arent', 'never', 'un']);

/** Typing mistakes between two words (a swap of neighbours counts once). */
export function distance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** 1 = same word, 0 = unrelated. Short words must match exactly. */
export function similar(a: string, b: string): number {
  if (a === b) return 1;
  // subscribe / unsubscribed: opposite, however alike they look.
  if (a.startsWith('un') !== b.startsWith('un') && similar(a.replace(/^un/, ''), b.replace(/^un/, '')) > 0) return 0;
  const len = Math.max(a.length, b.length);
  if (Math.min(a.length, b.length) < 3) return 0;
  const s = 1 - distance(a, b) / len;
  // One slip in a 4-5 letter word is fine; more is a different word.
  return s >= (len <= 5 ? 0.75 : 0.7) ? s : 0;
}

/** The words that matter, and whether the phrase is negative. */
function key(s: string): { ws: string[]; not: boolean } {
  const all = words(s.replace(/(\w)['’](\w)/g, '$1$2'));
  let not = false;
  const ws: string[] = [];
  for (const w of all) {
    if (NEGATIONS.has(w)) not = true;
    else if (/^un(paid|assigned|verified|read)/.test(w)) {
      not = true;
      ws.push(w.slice(2));
    } else if (!FILLER.has(w)) ws.push(w);
  }
  // "customers" alone is the word itself, not filler.
  return { ws: ws.length ? ws : all.filter((w) => !NEGATIONS.has(w)), not };
}

/** Other words people use for the CRM's own tags. Used only when the account has that tag. */
const TAG_WORDS: Record<string, string[]> = {
  not_on_whatsapp: ['not on whatsapp', 'no whatsapp', 'without whatsapp', 'whatsapp nahi', 'not having whatsapp', 'not available whatsapp'],
  unsubscribe: ['unsubscribed', 'opted out', 'opt out', 'optout', 'stopped messages', 'stop messages'],
  opt_out_review: ['opt out review', 'review opt out'],
  payment_link_sent: ['payment link', 'link sent', 'got payment link', 'sent link'],
  payment_screenshot: ['screenshot', 'payment receipt', 'receipt', 'payment proof', 'sent screenshot'],
  callback_requested: ['callback', 'call back', 'callback request', 'wants call', 'asked call'],
  webinar_registered: ['registered', 'webinar', 'registered webinar', 'webinar registration'],
  website_registration: ['website', 'registered website', 'website lead'],
  manually_closed: ['not proceeding', 'not interested', 'declined', 'manually closed'],
  closed_lost: ['lost', 'closed lost', 'dead'],
  customer: ['customers', 'converted', 'bought'],
  paid: ['payed', 'full paid', 'fully paid', 'payment done'],
  bot_detected: ['bot', 'bots', 'robot', 'automated'],
};

/** How well the asked words cover a name's words (and the other way round). */
function cover(asked: string[], target: string[]): number {
  if (!asked.length || !target.length) return 0;
  const best = (w: string, xs: string[]) => Math.max(0, ...xs.map((x) => similar(w, x)));
  const joined = similar(asked.join(''), target.join(''));
  const ab = asked.reduce((s, w) => s + best(w, target), 0) / asked.length;
  const ba = target.reduce((s, w) => s + best(w, asked), 0) / target.length;
  // Every asked word must mean something in the name.
  const each = asked.every((w) => best(w, target) > 0) ? ab * 0.6 + ba * 0.4 : 0;
  return Math.max(joined, each);
}

/** The best matches: one when it is clear, several when it is a tie, none when nothing fits. */
function best<T>(scored: { item: T; score: number }[], min: number, tie = 0.05): T[] {
  const top = Math.max(0, ...scored.map((s) => s.score));
  if (top < min) return [];
  return scored.filter((s) => s.score >= top - tie && s.score >= min).map((s) => s.item);
}

export function matchTag<T extends { name: string }>(asked: string, tags: T[]): T[] {
  const same = tags.filter((t) => words(t.name).join('') === words(asked).join(''));
  if (same.length) return same.slice(0, 1);
  const q = key(asked);
  const score = (name: string, phrase: string) => {
    const k = key(phrase);
    if (k.not !== q.not) return 0;
    // "not on whatsapp": the filler "on" is gone on both sides.
    return cover(q.ws, k.ws) * (phrase === name ? 1 : 0.98);
  };
  return best(
    tags.map((t) => {
      const own = words(t.name).join('_');
      return { item: t, score: Math.max(score(t.name, t.name), ...(TAG_WORDS[own] ?? []).map((p) => score(t.name, p))) };
    }),
    0.68,
  );
}

/** People by (part of) their name, typing mistakes allowed. */
export function matchName<T extends { name: string }>(asked: string, people: T[]): T[] {
  const q = words(asked);
  if (!q.length) return [];
  const full = q.join(' ');
  const exact = people.filter((p) => words(p.name).join(' ') === full);
  if (exact.length) return exact;
  const whole = people.filter((p) => q.every((w) => words(p.name).includes(w)));
  if (whole.length) return whole;
  const starts = people.filter((p) => q.every((w) => w.length >= 2 && words(p.name).some((x) => x.startsWith(w))));
  if (starts.length) return starts;
  return best(people.map((p) => ({ item: p, score: nameScore(q, words(p.name)) })), 0.7, 0.03);
}

/** Letters that sound alike in Indian names written in English. */
const sound = (w: string) => w.replace(/ee|ii/g, 'i').replace(/oo|uu/g, 'u').replace(/aa/g, 'a').replace(/w/g, 'v').replace(/ph/g, 'f').replace(/sh/g, 's').replace(/(.)\1+/g, '$1');

function nameScore(q: string[], name: string[]): number {
  if (!name.length) return 0;
  const each = q.map((w) => Math.max(0, ...name.map((x) => (sound(w).length >= 3 && sound(w) === sound(x) ? 0.95 : similar(w, x)))));
  return each.every((s) => s > 0) ? each.reduce((a, b) => a + b, 0) / each.length : 0;
}

/** Leads with a name like this, best first. */
export function closeNames<T extends { name: string | null }>(asked: string, people: T[], max: number): T[] {
  const q = words(asked).filter((w) => w.length > 1);
  if (!q.length) return [];
  return people
    .map((p) => ({ p, s: nameScore(q, words(p.name ?? '')) }))
    .filter((x) => x.s >= 0.7)
    .sort((a, b) => b.s - a.s)
    .slice(0, max)
    .map((x) => x.p);
}

const STATUS_WORDS: Record<string, string[]> = {
  no_answer: ['no answer', 'not answered', 'didnt pick up', 'not picked', 'not picking up', 'no response', 'not reachable', 'ringing', 'missed', 'nahi uthaya'],
  new: ['new', 'not called', 'not called yet', 'fresh', 'uncalled', 'pending', 'open'],
  called: ['called', 'spoke', 'spoken', 'talked', 'contacted', 'answered', 'connected', 'reached'],
  done: ['done', 'completed', 'finished', 'closed'],
};

/** Call status in the CRM's own terms; null when it means nothing. */
export function matchStatus(asked: string): string | null {
  const flat = words(asked).join('_');
  if (flat in STATUS_WORDS) return flat;
  const q = key(asked);
  const hits = best(
    Object.entries(STATUS_WORDS).map(([status, phrases]) => ({
      item: status,
      score: Math.max(
        ...phrases.map((p) => {
          const k = key(p);
          const negative = k.not || /^(ringing|missed|fresh|uncalled|new|pending|open)$/.test(p);
          if (q.not && !negative) return 0;
          if (!q.not && k.not) return 0;
          return cover(q.ws, k.ws);
        }),
      ),
    })),
    0.7,
  );
  return hits.length === 1 ? hits[0] : null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Any usual way to write a day → YYYY-MM-DD (day first, as in India). Null: not a date. */
export function parseDay(raw: string, tzOffsetMin: number, now = Date.now()): string | null {
  const s = norm(raw).trim();
  const local = now - tzOffsetMin * 60_000;
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  if (/^(today|aaj|now)$/.test(s)) return day(local);
  if (/^(yesterday|yday)$/.test(s)) return day(local - 864e5);
  const make = (y: number, m: number, d: number) => {
    const at = new Date(Date.UTC(y, m - 1, d));
    return at.getUTCFullYear() === y && at.getUTCMonth() === m - 1 && at.getUTCDate() === d ? day(at.getTime()) : null;
  };
  // Without a year: the latest such day that isn't in the future.
  const recent = (m: number, d: number) => {
    const y = new Date(local).getUTCFullYear();
    const at = make(y, m, d);
    return at && at > day(local) ? make(y - 1, m, d) : at;
  };
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:t.*)?$/);
  if (m) return make(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})(?:[-/.](\d{4}|\d{2}))?$/);
  if (m) return m[3] ? make(+m[3] < 100 ? 2000 + +m[3] : +m[3], +m[2], +m[1]) : recent(+m[2], +m[1]);
  const dm = s.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([a-z]{3,9})\.?,?(?:[\s-]+(\d{4}))?$/);
  const md = s.match(/^([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?(?:\s+(\d{4}))?$/);
  const [d, mon, y] = dm ? [dm[1], dm[2], dm[3]] : md ? [md[2], md[1], md[3]] : [];
  const mi = mon ? MONTHS.indexOf(mon.slice(0, 3)) + 1 : 0;
  if (!d || !mi) return null;
  return y ? make(+y, mi, +d) : recent(mi, +d);
}

// ============================================================
// Lead funnel (Insights → Funnel). Pure: the API loads the rows, this
// turns them into the numbers on the page. One cohort = the leads who
// registered on the website in the chosen dates; every step counts
// PEOPLE from that cohort (never messages), so the steps compare.
// ============================================================

/** Tags that mark a website (webinar) registration. */
export const REGISTRATION_TAGS = ['website_registration', 'webinar_registered'];
/** The confirmation template the journey sends at registration. */
export const CONFIRMATION_TEMPLATE = 'sg_registration_confirmed';

export interface FunnelInput {
  /** Leads who registered in the range. */
  cohort: string[];
  /** Confirmation sends for those leads (one row per send). */
  confirmations: { contact_id: string; status: string | null }[];
  /** Leads who wrote or tapped at least once. */
  replied: Set<string>;
  /** Button taps by those leads. */
  clicks: { contact_id: string; button: string }[];
  /** Tag names per lead. */
  tags: Map<string, Set<string>>;
  /** Leads with a recorded payment (conversions). */
  converted: Set<string>;
}

export interface FunnelResult {
  registered: number;
  confirmationSent: number;
  confirmationDelivered: number;
  confirmationRead: number;
  replied: number;
  neverReplied: number;
  buttons: { button: string; people: number; taps: number }[];
  tappedAnyButton: number;
  paymentLinkSent: number;
  paymentScreenshot: number;
  paid: number;
  notPaid: number;
  optedOut: number;
}

const DELIVERED = new Set(['delivered', 'read']);

/** Same words with different apostrophes / case / spaces → one button. */
export function normalizeButton(label: string | null | undefined): string {
  return String(label ?? '')
    .replace(/[’‘`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function computeFunnel(input: FunnelInput): FunnelResult {
  const cohort = new Set(input.cohort);
  const inCohort = (id: string) => cohort.has(id);

  const sent = new Set<string>();
  const delivered = new Set<string>();
  const read = new Set<string>();
  for (const c of input.confirmations) {
    if (!inCohort(c.contact_id) || c.status === 'failed') continue;
    sent.add(c.contact_id);
    if (DELIVERED.has(String(c.status))) delivered.add(c.contact_id);
    if (c.status === 'read') read.add(c.contact_id);
  }

  const byButton = new Map<string, { button: string; people: Set<string>; taps: number }>();
  const tapped = new Set<string>();
  for (const c of input.clicks) {
    if (!inCohort(c.contact_id)) continue;
    const label = normalizeButton(c.button);
    if (!label) continue;
    const key = label.toLowerCase();
    const row = byButton.get(key) ?? { button: label, people: new Set<string>(), taps: 0 };
    row.people.add(c.contact_id);
    row.taps++;
    byButton.set(key, row);
    tapped.add(c.contact_id);
  }

  const has = (id: string, tag: string) => input.tags.get(id)?.has(tag) ?? false;
  let linkSent = 0;
  let screenshot = 0;
  let paid = 0;
  let optedOut = 0;
  let replied = 0;
  for (const id of cohort) {
    if (has(id, 'payment_link_sent')) linkSent++;
    if (has(id, 'payment_screenshot')) screenshot++;
    if (input.converted.has(id) || has(id, 'paid') || has(id, 'customer')) paid++;
    if (has(id, 'unsubscribe')) optedOut++;
    if (input.replied.has(id)) replied++;
  }

  return {
    registered: cohort.size,
    confirmationSent: sent.size,
    confirmationDelivered: delivered.size,
    confirmationRead: read.size,
    replied,
    neverReplied: cohort.size - replied,
    buttons: [...byButton.values()]
      .map((b) => ({ button: b.button, people: b.people.size, taps: b.taps }))
      .sort((a, b) => b.people - a.people || a.button.localeCompare(b.button)),
    tappedAnyButton: tapped.size,
    paymentLinkSent: linkSent,
    paymentScreenshot: screenshot,
    paid,
    notPaid: cohort.size - paid,
    optedOut,
  };
}

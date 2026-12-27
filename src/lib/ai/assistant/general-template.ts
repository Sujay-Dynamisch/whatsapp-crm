// Outside WhatsApp's 24-hour window only an approved template can be sent.
// A "general" template ("Hi {{1}}, … {{2}} …") carries the user's own text,
// so the message card can use it by itself. No server imports: the card
// uses this too.

export interface GeneralTemplate {
  name: string;
  language: string;
  body: string;
}

export interface TemplateRow {
  name: string;
  language: string | null;
  body_text: string | null;
  category?: string | null;
  header_type?: string | null;
  header_content?: string | null;
  buttons?: unknown;
}

/** WhatsApp's limit for a template body with the values filled in. */
export const TEMPLATE_BODY_MAX = 1024;

const VAR = /\{\{\s*(\w+)\s*\}\}/g;
const vars = (s: string) => [...new Set([...s.matchAll(VAR)].map((m) => m[1]))];

/** Named "general", greets {{first}} by name, has one more slot for the text, and needs nothing else. */
function usable(t: TemplateRow): boolean {
  const body = t.body_text ?? '';
  const [first, second, ...rest] = vars(body);
  if (!/(^|_)general(_|$)/i.test(t.name) || !first || !second || rest.length) return false;
  if (!new RegExp(`\\b(?:hi|hello|hey|dear|namaste)\\W*\\{\\{\\s*${first}\\s*\\}\\}`, 'i').test(body)) return false;
  // Media headers and variables elsewhere need values we don't have.
  if (t.header_type && t.header_type.toLowerCase() !== 'text') return false;
  return !vars(`${t.header_content ?? ''} ${JSON.stringify(t.buttons ?? [])}`).length;
}

export function pickGeneralTemplate(rows: TemplateRow[]): GeneralTemplate | null {
  const ok = rows.filter(usable);
  const t = ok.find((r) => r.category?.toLowerCase() === 'utility') ?? ok[0];
  return t ? { name: t.name, language: t.language || 'en_US', body: t.body_text! } : null;
}

/** WhatsApp refuses line breaks, tabs and long gaps inside a template value. */
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The two values and the message exactly as the lead will read it. */
export function fillGeneralTemplate(t: GeneralTemplate, name: string | null, text: string): { params: string[]; preview: string } {
  const who = oneLine(name ?? '') || 'there';
  const message = oneLine(text);
  // The template already says "Hi <name>," so drop a second greeting.
  const names = [who, who.split(' ')[0], 'there'].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const rest = message.replace(new RegExp(`^(?:hi|hello|hey)(?:\\s+(?:${names}))?\\s*[!,.]+\\s*`, 'i'), '');
  const params = [who, rest ? rest[0].toUpperCase() + rest.slice(1) : message];
  const keys = vars(t.body);
  return { params, preview: t.body.replace(VAR, (_, k: string) => params[keys.indexOf(k)]) };
}

// ============================================================
// AI Assistant: WhatsApp messages waiting for the user's tap.
//
// The model can only ASK for a message ({to, text}). This file finds the
// lead and what WhatsApp allows; the chat shows a card, and only the
// user's tap on Send calls /api/whatsapp/send. Nothing here sends.
// ============================================================

import { sendBlocks, SEND_BLOCK_TEXT } from '@/lib/contacts/send-block';
import { windowOpen } from '@/lib/whatsapp/window';

import { pickGeneralTemplate, type GeneralTemplate, type TemplateRow } from './general-template';
import { memberNames, similarLeads, type Ctx } from './tools';

export const MAX_DRAFTS = 5;
/** WhatsApp's limit for one text message. */
export const MAX_MESSAGE_CHARS = 4096;
const MAX_PEOPLE = 6;

export interface SendRequest {
  to: string;
  text: string;
}

export interface DraftPerson {
  contactId: string;
  name: string | null;
  phone: string | null;
  caller: string | null;
  /** They wrote in the last 24 hours: free text is allowed. Otherwise only a template. */
  windowOpen: boolean;
  /** Why they can't be messaged at all. */
  blocked: string | null;
}

export interface MessageDraft {
  to: string;
  text: string;
  /** Leads that match "to". More than one: the user picks. */
  people: DraftPerson[];
  /** Carries the text when a lead hasn't written in 24 hours. Null: the user picks a template. */
  template: GeneralTemplate | null;
}

export function parseSendRequests(v: unknown): SendRequest[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
    .map((x) => ({
      to: typeof x.to === 'string' || typeof x.to === 'number' ? String(x.to).trim() : '',
      text: typeof x.text === 'string' ? x.text.trim().slice(0, MAX_MESSAGE_CHARS) : '',
    }))
    .filter((x) => x.to && x.text);
}

/** How to look the lead up: by phone when "to" holds a number, else by name. Null: nothing usable. */
export function lookupPattern(to: string): { column: 'phone' | 'name'; pattern: string } | null {
  const phone = to.match(/\+?\d[\d\s-]{5,}\d/)?.[0].replace(/\D/g, '') ?? '';
  if (phone.length >= 7) return { column: 'phone', pattern: `%${phone.slice(-10)}%` };
  const name = to.replace(/[,()%*_\\]/g, ' ').replace(/\s+/g, ' ').trim();
  return name.length >= 2 ? { column: 'name', pattern: `%${name}%` } : null;
}

export async function buildDrafts(ctx: Ctx, requests: SendRequest[]): Promise<{ drafts: MessageDraft[]; notes: string[] }> {
  const notes: string[] = [];
  if (requests.length > MAX_DRAFTS) {
    notes.push(`I can prepare up to ${MAX_DRAFTS} messages at a time, so only the first ${MAX_DRAFTS} are shown. For many leads, use Broadcasts.`);
  }
  const [names, templates] = await Promise.all([
    memberNames(ctx),
    ctx.db
      .from('message_templates')
      .select('name, language, body_text, category, header_type, header_content, buttons')
      .eq('account_id', ctx.accountId)
      .eq('status', 'APPROVED')
      .order('created_at', { ascending: false }),
  ]);
  if (templates.error) console.error('[ai/assistant] templates:', templates.error.message);
  const template = pickGeneralTemplate((templates.data ?? []) as TemplateRow[]);

  const results = await Promise.all(
    requests.slice(0, MAX_DRAFTS).map(async (r): Promise<{ draft?: MessageDraft; notes: string[] }> => {
      try {
        const look = lookupPattern(r.to);
        if (!look) return { notes: [`I couldn't tell who "${r.to}" is. Nothing was sent.`] };
        let q = ctx.db.from('contacts').select('id, name, phone, assigned_caller_id').eq('account_id', ctx.accountId).ilike(look.column, look.pattern);
        // A caller only finds (and messages) their own leads.
        if (ctx.callerId) q = q.eq('assigned_caller_id', ctx.callerId);
        const { data, error } = await q.order('created_at', { ascending: false }).limit(MAX_PEOPLE + 1);
        if (error) throw new Error(error.message);
        const exact = data ?? [];
        // Misspelled name: offer the closest leads; the user checks the card before sending.
        const found = exact.length || look.column === 'phone' ? exact : await similarLeads(ctx, r.to, MAX_PEOPLE);
        const guessed = !exact.length && found.length > 0;
        if (!found.length) {
          return { notes: [`No lead found for "${r.to}"${ctx.callerId ? ' in your leads' : ''}. Nothing was sent.`] };
        }
        const shown = found.slice(0, MAX_PEOPLE);
        const ids = shown.map((c) => c.id as string);
        const [blocks, convs] = await Promise.all([
          sendBlocks(ctx.db, ids),
          ctx.db.from('conversations').select('id, contact_id').eq('account_id', ctx.accountId).in('contact_id', ids),
        ]);
        if (convs.error) throw new Error(convs.error.message);
        const open = new Set<string>();
        await Promise.all(
          (convs.data ?? []).map(async (c) => {
            if (await windowOpen(ctx.db, c.id as string)) open.add(c.contact_id as string);
          }),
        );
        return {
          draft: {
            to: r.to,
            text: r.text,
            template,
            people: shown.map((c) => {
              const block = blocks.get(c.id as string);
              const owner = c.assigned_caller_id as string | null;
              return {
                contactId: c.id as string,
                name: (c.name as string | null) ?? null,
                phone: (c.phone as string | null) ?? null,
                caller: owner ? (names.get(owner) ?? null) : null,
                windowOpen: open.has(c.id as string),
                blocked: block ? SEND_BLOCK_TEXT[block] : null,
              };
            }),
          },
          notes: guessed
            ? [`Nobody is called exactly "${r.to}". The closest name is shown: check it is the right person before you send.`]
            : found.length > MAX_PEOPLE ? [`More leads match "${r.to}" than shown. Give the phone number if the right one is missing.`] : [],
        };
      } catch (err) {
        console.error('[ai/assistant] message draft failed:', err);
        return { notes: [`Could not prepare the message for "${r.to}". Nothing was sent.`] };
      }
    }),
  );

  return {
    drafts: results.flatMap((x) => (x.draft ? [x.draft] : [])),
    notes: [...notes, ...results.flatMap((x) => x.notes)],
  };
}

// ---------- no fake "done" ----------

const DID_IT = [
  /^\W*(?:done|sent|ho gaya|kar diya|bhej diya)\b/i,
  /\b(?:i(?:'|’)ve|i have|i)\s+(?:just\s+|now\s+|successfully\s+|already\s+)?(?:sent|messaged|updated|assigned|deleted|removed|changed|moved|marked|tagged|scheduled)\b/i,
  /\b(?:bhej|kar)\s+(?:diya|di)\b/i,
];
const WAS_SENT = /\b(?:message|msg|reminder|template|whatsapp|it)\s+(?:has been|have been|was|is|been)\s+(?:now\s+|successfully\s+)?(?:sent|delivered|scheduled)\b/i;

/**
 * The answer says an action happened. The Assistant itself can never do one.
 * `aboutData`: it is describing tool results, where "the message was
 * delivered" can be a plain fact about a broadcast.
 */
export const claimsAction = (text: string, aboutData = false) => DID_IT.some((re) => re.test(text)) || (!aboutData && WAS_SENT.test(text));

/** True at any point in the chat, also after an earlier card was really sent. */
export const NOTHING_SENT_NOTE = 'This answer did not send or change anything. A WhatsApp message goes out only when you tap Send on a message card.';

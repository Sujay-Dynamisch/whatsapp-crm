// ============================================================
// A template, sent as a free message when the 24-hour window is open.
//
// Same header, body, footer and buttons as the template, so it looks the
// same to the lead and a tap comes back as the same text ("Ready to Join"):
//   * no buttons      → text (header in bold on top)
//   * 1–3 quick reply → reply buttons
//   * 4–10 quick reply → a list menu (WhatsApp allows only 3 buttons)
// Anything that can't look the same (media header, header with a
// variable, URL / phone buttons, carousel) → null: send the template.
// ============================================================

import type { MessageTemplate } from '@/types';
import { renderTemplateBody } from '@/lib/whatsapp/template-body';

export type FreeFormMessage =
  | { kind: 'text'; text: string }
  | { kind: 'buttons'; header?: string; body: string; footer?: string; buttons: string[] }
  | { kind: 'list'; header?: string; body: string; footer?: string; buttons: string[] };

export function templateAsFreeMessage(row: MessageTemplate | null, params: string[]): FreeFormMessage | null {
  if (!row?.body_text || row.template_type === 'carousel') return null;
  if (row.header_type && row.header_type !== 'text') return null;
  const header = row.header_content?.trim() || undefined;
  if (header && /\{\{/.test(header)) return null;
  const buttons = row.buttons ?? [];
  if (buttons.some((b) => b.type !== 'QUICK_REPLY')) return null;
  const titles = buttons.map((b) => b.text.trim()).filter(Boolean);
  // Meta limits: reply button title ≤ 20 chars, list row title ≤ 24.
  if (titles.length > 10 || titles.some((t) => t.length > (titles.length <= 3 ? 20 : 24))) return null;

  const body = renderTemplateBody(row.body_text, params).trim();
  if (!body || /\{\{\s*\w+\s*\}\}/.test(body)) return null; // a value is missing
  const footer = row.footer_text?.trim() || undefined;

  if (!titles.length) return { kind: 'text', text: [header && `*${header}*`, body, footer && `_${footer}_`].filter(Boolean).join('\n\n') };
  return { kind: titles.length <= 3 ? 'buttons' : 'list', header, body, footer, buttons: titles };
}

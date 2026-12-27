// ============================================================
// AI Assistant: plan → (ask | run data tools) → answer.
//
// Step 1 asks the model for a JSON plan: answer directly, ask the admin a
// clarifying question with tap-able options, or call up to 3 read-only
// data tools (tools.ts). Step 2 (only when tools ran) turns the results into
// a short answer, or looks once more when a tool failed, found nothing or
// more data is needed. Misspelled tags and names are matched in fuzzy.ts. Tables and numbers come from the database, never from
// the model, so they can't be made up.
//
// WhatsApp messages: the model can only ask for one ("send"). The reply
// then carries drafts, and the user's tap on Send is what sends
// (message-drafts.ts).
// ============================================================

import { generateReply } from '@/lib/ai/generate';
import type { AiConfig, ChatMessage } from '@/lib/ai/types';

import { SENT_MARK, stripAppNotes } from './app-note';
import {
  MAX_DRAFTS,
  NOTHING_SENT_NOTE,
  buildDrafts,
  claimsAction,
  parseSendRequests,
  type MessageDraft,
  type SendRequest,
} from './message-drafts';
import { TOOL_DOCS, ToolInputError, memberNames, runTool, tagNames, type Ctx, type DataTable, type Stat, type ToolCall } from './tools';

export interface AssistantAsk {
  question: string;
  options: string[];
}
export interface AssistantReply {
  text: string;
  ask: AssistantAsk | null;
  suggestions: string[];
  tables: DataTable[];
  stats: Stat[];
  /** Tools that failed (bad caller name, …): shown as a note. */
  notes: string[];
  /** WhatsApp messages waiting for the user to tap Send. */
  drafts: MessageDraft[];
}

const MAX_CALLS = 3;
/** Rows of each table the model sees when writing the answer (it shows in full below). */
const ROWS_FOR_MODEL = 25;

/** Pull the first JSON object out of a model reply (handles ``` fences and stray text). */
export function extractJson(raw: string): Record<string, unknown> | null {
  const body = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const v = JSON.parse(body.slice(start, end + 1));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const strings = (v: unknown, max: number, len = 120): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim().slice(0, len)).slice(0, max) : [];

export function parsePlan(raw: string): { text: string; ask: AssistantAsk | null; calls: ToolCall[]; send: SendRequest[]; suggestions: string[] } {
  const j = extractJson(raw);
  // Not JSON → treat the whole reply as the answer.
  if (!j) return { text: raw.trim(), ask: null, calls: [], send: [], suggestions: [] };
  const askRaw = j.ask as Record<string, unknown> | null | undefined;
  const ask =
    askRaw && typeof askRaw === 'object' && typeof askRaw.question === 'string' && askRaw.question.trim()
      ? { question: askRaw.question.trim(), options: strings(askRaw.options, 5, 80) }
      : null;
  const calls = (Array.isArray(j.calls) ? j.calls : [])
    .filter((c): c is ToolCall => !!c && typeof c === 'object' && typeof (c as ToolCall).tool === 'string')
    .slice(0, MAX_CALLS);
  return { text: typeof j.text === 'string' ? j.text.trim() : '', ask, calls: ask ? [] : calls, send: ask ? [] : parseSendRequests(j.send), suggestions: strings(j.suggestions, 4) };
}

function today(tzOffsetMin: number): string {
  const d = new Date(Date.now() - tzOffsetMin * 60_000);
  return `${d.toISOString().slice(0, 10)} (${d.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' })})`;
}

const SEND_RULES = `What you can and can't do:
- You can only READ data and prepare WhatsApp messages. You can't change anything (assign, tag, update, delete, schedule, broadcast). If asked, say so plainly and name the page where the user can do it (Contacts, Inbox, Callbacks, Callers or Broadcasts).
- To message a lead, fill "send": [{"to": "<phone number if known, else the lead's name>", "text": "<the exact WhatsApp message>"}] (max ${MAX_DRAFTS}, one per lead). The app shows each one as a card, and it goes out only when the user taps Send on it.
- With "send", "text" is one short line such as "Here is the message. Check it and tap Send."
- Use the user's own wording when they give it. Never put placeholders like [name], and never add facts, prices or links you weren't given. If you don't know who to message or what about, use "ask".
- For more than ${MAX_DRAFTS} leads, tell them to use the Broadcasts page.
- NEVER say or imply that a message was sent, or that anything was done, unless the chat has an "${SENT_MARK}" line for it. Never write app notes yourself.`;

const UNDERSTAND = `Understanding the user:
- People type fast. Expect spelling mistakes, repeated or missing words, no underscores, and Hindi / Hinglish ("aaj ke paid leads dikhao"). Work out what they mean from the tags, callers and tools here, and act on it.
- Never say that a tag, person or list doesn't exist because of how it was typed. Take the closest one and say in a few words what you understood.
- Example: "give me list of list of not on whatsap" → {"tool": "leads", "args": {"tags": ["not_on_whatsapp"]}}. "nehas leads who dint pick" → {"tool": "leads", "args": {"caller": "Neha", "status": "no_answer"}}. "who still owe money" → {"tool": "payments", "args": {"status": "part_paid"}}.
- Mind the word "not": "not paid" is the opposite of "paid". For "has no such tag" use without_tags.
- A short follow-up ("only yesterday", "and Purvi?", "same for paid") keeps the filters of the question before it.
- Answer in the language the user writes in.`;

const accountWords = (callers: string[], tags: string[], isCaller: boolean) =>
  [
    ...(isCaller ? [] : [`Callers in this account: ${callers.length ? callers.join(', ') : 'none'}.`]),
    `Tags in this account: ${tags.length ? tags.slice(0, 100).join(', ') : 'none'}.`,
  ].join('\n');

function planPrompt(callers: string[], tags: string[], tzOffsetMin: number, callerName?: string): string {
  const who = callerName
    ? `talking to ${callerName}, a caller (sales person). They can only see THEIR OWN assigned leads and payments — the data tools are automatically limited to them, so never pass another caller's name and don't offer broadcast results`
    : 'talking to the business admin';
  return `You are the AI assistant inside a WhatsApp CRM, ${who}. Today is ${today(tzOffsetMin)}.
Help with their CRM data (leads, tags, callers, calls, payments, broadcasts) and anything else they ask (writing messages, ideas, reading files they attach).

Reply with ONE JSON object and nothing else:
{"ask": null, "calls": [], "send": [], "text": "", "suggestions": []}

- "calls": data tools to run when the answer needs their data (max ${MAX_CALLS}). Each: {"tool": "<name>", "args": {...}}. Never make up numbers or names — use a tool.
- "ask": when two meanings are equally likely AND a guess could give the wrong data or action, ask ONE short question with 2-4 short tap-able options: {"question": "...", "options": ["...", "..."]}. Then leave calls empty. Don't ask when a sensible default exists (e.g. "this month", all callers).
- "text": your answer in short, friendly Markdown when no tool is needed (headings, **bold**, lists welcome). Leave empty when you call tools.
- "send": WhatsApp messages to prepare (rules below). If you must look up who to message first, call the tool now; you can fill "send" after you see the results.
- "suggestions": up to 3 short follow-up questions the admin might tap next.

${UNDERSTAND}

${SEND_RULES}

Data tools:
${TOOL_DOCS}

${accountWords(callers, tags, Boolean(callerName))}
Dates: convert "this week", "last month", "yesterday" etc. to YYYY-MM-DD yourself.`;
}

const answerPrompt = (again: string | null) => `You are the AI assistant inside a WhatsApp CRM. The data tools you asked for have run; their results are below.
Write the answer for the user, in the language they write in, in short, friendly Markdown: the key numbers and 1-3 useful insights. The full tables and number cards are shown under your answer (with CSV / PDF download), so do not repeat the rows. Never invent numbers that are not in the results. If a result has a NOTE, tell the user in a few words what was understood.
${
  again
    ? `
If a tool failed, found nothing because of a wrong filter, or you need one more look to answer, fill "calls" (max ${MAX_CALLS}, same format) instead of "text": fix the arguments and it runs once more. Don't repeat a call that already worked. A true "0 found" is an answer: say it.

${again}
`
    : '\nNo more tools can run: answer from what is here, and say plainly what could not be found.\n'
}
${SEND_RULES}

Reply with ONE JSON object and nothing else: {"text": "...", "ask": null, "calls": [], "send": [], "suggestions": ["up to 3 short follow-up questions"]}`;

type Result = { call: ToolCall; table?: DataTable; stats?: Stat[]; note?: string; error?: string };

function describeResults(results: Result[]): string {
  return results
    .map(({ call, table, stats, note, error }) => {
      const head = `Tool ${call.tool} ${JSON.stringify(call.args ?? {})}`;
      if (error) return `${head}\nERROR: ${error}`;
      const parts = [head];
      if (note) parts.push(`NOTE: ${note}`);
      if (stats) parts.push(stats.map((s) => `${s.label}: ${s.value}${s.hint ? ` (${s.hint})` : ''}`).join('\n'));
      if (table) {
        parts.push(`Table "${table.title}": ${table.total} rows matched${table.total > table.rows.length ? ` (showing ${table.rows.length})` : ''}.`);
        parts.push(JSON.stringify(table.rows.slice(0, ROWS_FOR_MODEL)));
      }
      return parts.join('\n');
    })
    .join('\n\n');
}

export async function runAssistant(args: { config: AiConfig; ctx: Ctx; messages: ChatMessage[] }): Promise<AssistantReply> {
  const { config, ctx, messages } = args;
  const [names, { data: callerRows }, tags] = await Promise.all([
    memberNames(ctx),
    ctx.db.from('callers').select('user_id').eq('account_id', ctx.accountId),
    // Only helps the model; the tools read the tags themselves.
    tagNames(ctx).catch(() => [] as string[]),
  ]);
  const callerNames = (callerRows ?? []).map((c) => names.get(c.user_id as string)).filter((n): n is string => !!n);
  const me = ctx.callerId ? (names.get(ctx.callerId) ?? 'the caller') : undefined;

  const first = await generateReply({ config, systemPrompt: planPrompt(callerNames, tags, ctx.tzOffsetMin, me), messages, raw: true });
  const plan = parsePlan(first.text);
  if (plan.ask || plan.calls.length === 0) {
    // After a real send, "it was sent" can be a plain fact.
    const sentBefore = messages.some((m) => m.role === 'assistant' && m.content.includes(SENT_MARK));
    return { ask: plan.ask, suggestions: plan.suggestions, tables: [], stats: [], ...(await withDrafts(ctx, plan.text, plan.send, sentBefore)) };
  }

  const run = (calls: ToolCall[]): Promise<Result[]> =>
    Promise.all(
      calls.map(async (call): Promise<Result> => {
        try {
          return { call, ...(await runTool(ctx, call)) };
        } catch (err) {
          if (!(err instanceof ToolInputError)) console.error('[ai/assistant] tool failed:', call.tool, err);
          return { call, error: err instanceof ToolInputError ? err.message : 'Could not read this data' };
        }
      }),
    );
  // Roles must alternate for some providers: plan (assistant) → results (user).
  const turns: ChatMessage[] = [...messages, { role: 'assistant', content: first.text }];
  const answer = async (results: Result[], again: string | null) => {
    turns.push({ role: 'user', content: `Tool results:\n\n${describeResults(results)}` });
    const r = await generateReply({ config, systemPrompt: answerPrompt(again), messages: turns, raw: true });
    turns.push({ role: 'assistant', content: r.text });
    return parsePlan(r.text);
  };

  let results = await run(plan.calls);
  let ans = await answer(results, `Data tools:\n${TOOL_DOCS}\n\n${accountWords(callerNames, tags, Boolean(me))}`);
  const tried = new Set(plan.calls.map((c) => JSON.stringify(c)));
  const retry = ans.calls.filter((c) => !tried.has(JSON.stringify(c)));
  if (!ans.ask && ans.calls.length) {
    const more = await run(retry);
    // The second look replaces the calls that failed or found nothing.
    const useful = results.filter((r) => !r.error && (r.stats?.length || r.table?.total));
    if (more.some((r) => !r.error)) results = [...useful, ...more];
    ans = await answer(more.length ? more : results, null);
  }
  // The answer step knows who the leads are; fall back to the plan's message.
  const send = ans.ask || ans.send.length ? ans.send : plan.send;
  const out = await withDrafts(ctx, ans.text, send, true);
  return {
    ...out,
    ask: ans.ask,
    suggestions: ans.suggestions.length ? ans.suggestions.slice(0, 3) : plan.suggestions,
    tables: results.flatMap((r) => (r.table ? [r.table] : [])),
    stats: results.flatMap((r) => r.stats ?? []),
    notes: [...results.flatMap((r) => (r.error ? [r.error] : r.note ? [`${r.note}.`] : [])), ...out.notes],
  };
}

/** Prepare the asked messages, and never let the answer claim something was sent or done. */
async function withDrafts(ctx: Ctx, rawText: string, send: SendRequest[], aboutData: boolean): Promise<{ text: string; drafts: MessageDraft[]; notes: string[] }> {
  const text = stripAppNotes(rawText);
  if (!send.length) return { text, drafts: [], notes: claimsAction(text, aboutData) ? [NOTHING_SENT_NOTE] : [] };
  const { drafts, notes } = await buildDrafts(ctx, send);
  // The app words this itself, so it can't say "sent".
  const safe = drafts.length ? (text && !claimsAction(text) ? text : 'Here is the message. Check it and tap **Send**.') : '';
  return { text: safe, drafts, notes };
}

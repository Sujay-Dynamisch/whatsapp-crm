// ============================================================
// AI Assistant: plan → (ask | run data tools) → answer.
//
// Step 1 asks the model for a JSON plan: answer directly, ask the admin a
// clarifying question with tap-able options, or call up to 3 read-only
// data tools (tools.ts). Step 2 (only when tools ran) turns the results into
// a short answer. Tables and numbers come from the database, never from
// the model, so they can't be made up.
// ============================================================

import { generateReply } from '@/lib/ai/generate';
import type { AiConfig, ChatMessage } from '@/lib/ai/types';

import { TOOL_DOCS, ToolInputError, memberNames, runTool, type Ctx, type DataTable, type Stat, type ToolCall } from './tools';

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

export function parsePlan(raw: string): { text: string; ask: AssistantAsk | null; calls: ToolCall[]; suggestions: string[] } {
  const j = extractJson(raw);
  // Not JSON → treat the whole reply as the answer.
  if (!j) return { text: raw.trim(), ask: null, calls: [], suggestions: [] };
  const askRaw = j.ask as Record<string, unknown> | null | undefined;
  const ask =
    askRaw && typeof askRaw === 'object' && typeof askRaw.question === 'string' && askRaw.question.trim()
      ? { question: askRaw.question.trim(), options: strings(askRaw.options, 5, 80) }
      : null;
  const calls = (Array.isArray(j.calls) ? j.calls : [])
    .filter((c): c is ToolCall => !!c && typeof c === 'object' && typeof (c as ToolCall).tool === 'string')
    .slice(0, MAX_CALLS);
  return { text: typeof j.text === 'string' ? j.text.trim() : '', ask, calls: ask ? [] : calls, suggestions: strings(j.suggestions, 4) };
}

function today(tzOffsetMin: number): string {
  const d = new Date(Date.now() - tzOffsetMin * 60_000);
  return `${d.toISOString().slice(0, 10)} (${d.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' })})`;
}

function planPrompt(callers: string[], tzOffsetMin: number, callerName?: string): string {
  const who = callerName
    ? `talking to ${callerName}, a caller (sales person). They can only see THEIR OWN assigned leads and payments — the data tools are automatically limited to them, so never pass another caller's name and don't offer broadcast results`
    : 'talking to the business admin';
  return `You are the AI assistant inside a WhatsApp CRM, ${who}. Today is ${today(tzOffsetMin)}.
Help with their CRM data (leads, callers, payments, broadcasts) and anything else they ask (writing messages, ideas, reading files they attach).

Reply with ONE JSON object and nothing else:
{"ask": null, "calls": [], "text": "", "suggestions": []}

- "calls": data tools to run when the answer needs their data (max ${MAX_CALLS}). Each: {"tool": "<name>", "args": {...}}. Never make up numbers or names — use a tool.
- "ask": when the request is unclear AND a guess could give the wrong data or action, ask ONE short question with 2-4 short tap-able options: {"question": "...", "options": ["...", "..."]}. Then leave calls empty. Don't ask when a sensible default exists (e.g. "this month", all callers).
- "text": your answer in short, friendly Markdown when no tool is needed (headings, **bold**, lists welcome). Leave empty when you call tools.
- "suggestions": up to 3 short follow-up questions the admin might tap next.

Data tools:
${TOOL_DOCS}

${callerName ? '' : `Callers in this account: ${callers.length ? callers.join(', ') : 'none'}.`}
Dates: convert "this week", "last month", "yesterday" etc. to YYYY-MM-DD yourself.`;
}

const ANSWER_PROMPT = `You are the AI assistant inside a WhatsApp CRM. The data tools you asked for have run; their results are below.
Write the answer for the admin in short, friendly Markdown: the key numbers and 1-3 useful insights. The full tables and number cards are shown under your answer (with CSV / PDF download), so do not repeat the rows. Never invent numbers that are not in the results.
Reply with ONE JSON object and nothing else: {"text": "...", "suggestions": ["up to 3 short follow-up questions"]}`;

function describeResults(results: { call: ToolCall; table?: DataTable; stats?: Stat[]; error?: string }[]): string {
  return results
    .map(({ call, table, stats, error }) => {
      const head = `Tool ${call.tool} ${JSON.stringify(call.args ?? {})}`;
      if (error) return `${head}\nERROR: ${error}`;
      const parts = [head];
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
  const names = await memberNames(ctx);
  const { data: callerRows } = await ctx.db.from('callers').select('user_id').eq('account_id', ctx.accountId);
  const callerNames = (callerRows ?? []).map((c) => names.get(c.user_id as string)).filter((n): n is string => !!n);
  const me = ctx.callerId ? (names.get(ctx.callerId) ?? 'the caller') : undefined;

  const first = await generateReply({ config, systemPrompt: planPrompt(callerNames, ctx.tzOffsetMin, me), messages, raw: true });
  const plan = parsePlan(first.text);
  if (plan.ask || plan.calls.length === 0) {
    return { text: plan.text, ask: plan.ask, suggestions: plan.suggestions, tables: [], stats: [], notes: [] };
  }

  type Result = { call: ToolCall; table?: DataTable; stats?: Stat[]; error?: string };
  const results: Result[] = await Promise.all(
    plan.calls.map(async (call): Promise<Result> => {
      try {
        return { call, ...(await runTool(ctx, call)) };
      } catch (err) {
        if (!(err instanceof ToolInputError)) console.error('[ai/assistant] tool failed:', call.tool, err);
        return { call, error: err instanceof ToolInputError ? err.message : 'Could not read this data' };
      }
    }),
  );

  const second = await generateReply({
    config,
    systemPrompt: ANSWER_PROMPT,
    // Roles must alternate for some providers: plan (assistant) → results (user).
    messages: [...messages, { role: 'assistant', content: first.text }, { role: 'user', content: `Tool results:\n\n${describeResults(results)}` }],
    raw: true,
  });
  const ans = extractJson(second.text);
  return {
    text: ans && typeof ans.text === 'string' ? ans.text.trim() : second.text.trim(),
    ask: null,
    suggestions: ans ? strings(ans.suggestions, 3) : plan.suggestions,
    tables: results.flatMap((r) => (r.table ? [r.table] : [])),
    stats: results.flatMap((r) => r.stats ?? []),
    notes: results.flatMap((r) => (r.error ? [r.error] : [])),
  };
}

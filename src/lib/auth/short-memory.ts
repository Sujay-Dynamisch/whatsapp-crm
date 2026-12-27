// ============================================================
// The middleware asks "which features and permissions?" for every request of
// a page (often ten at once). The answer is kept in this server's memory for
// a few seconds, per person. So a role or feature change reaches the
// middleware within REMEMBER_MS; the database rules apply at once.
// Errors are never kept.
// ============================================================

export const REMEMBER_MS = 20_000;
const MAX_KEYS = 2000;

type Answer = { data: unknown; error: { message: string } | null };
const memory = new Map<string, { until: number; answer: Promise<Answer> }>();

export function rememberFor(key: string, ask: () => PromiseLike<Answer>, now = Date.now()): Promise<Answer> {
  const hit = memory.get(key);
  if (hit && hit.until > now) return hit.answer;
  const answer = Promise.resolve(ask());
  memory.delete(key);
  memory.set(key, { until: now + REMEMBER_MS, answer });
  if (memory.size > MAX_KEYS) memory.delete(memory.keys().next().value!);
  const forget = () => {
    if (memory.get(key)?.answer === answer) memory.delete(key);
  };
  answer.then((a) => a.error && forget(), forget);
  return answer;
}

/** Tests only. */
export const forgetAll = () => memory.clear();

// ============================================================
// Starting a contact's journey again part-way (callback follow-ups,
// a closed-lost lead writing back): the new run carries the last run's
// variables (links, texts…) and the outputs of steps it won't re-run;
// outputs of steps ahead of the start are dropped so they are recomputed.
// Pure.
// ============================================================

import type { JourneyGraph } from './graph';

/** Ids of the steps reachable from `start` (their old outputs would be stale). */
export function reachableFrom(graph: JourneyGraph, start: string, skip?: string): Set<string> {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const seen = new Set<string>();
  const stack = [start];
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id) || !byId.has(id) || id === skip) continue;
    seen.add(id);
    for (const t of Object.values(byId.get(id)!.next ?? {})) if (t) stack.push(t);
  }
  return seen;
}

/** Step ids whose outputs a step reads (`nodes.x`, `nodes['x']`, `nodes["x"]`). */
function readsOf(node: JourneyGraph['nodes'][number]): Set<string> {
  const text = JSON.stringify(node.config ?? {});
  const out = new Set<string>();
  for (const m of text.matchAll(/nodes(?:\.([A-Za-z_][\w]*)|\[\\?['"]([^'"\\]+)\\?['"]\])/g)) out.add(m[1] ?? m[2]);
  return out;
}

/**
 * vars + still-valid node outputs of `previous` for a run starting at
 * `startAt`. An output of a step ahead is dropped (it will be recomputed),
 * except a computed (code) step's output that another step can read before
 * the code step runs again — e.g. the callback "after" step reads the booked
 * webinar (`nodes.schedule`), which is only re-run if the lead asks to
 * reschedule; dropping it made the run forget a webinar still ahead.
 * Loop counters and sent messages are always dropped so a stage restarts.
 */
export function carriedContext(
  graph: JourneyGraph,
  previous: Record<string, unknown> | null | undefined,
  startAt: string
): { vars: Record<string, unknown>; nodes: Record<string, unknown> } {
  const prev = (previous ?? {}) as { vars?: Record<string, unknown>; nodes?: Record<string, unknown> };
  const ahead = reachableFrom(graph, startAt);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const readBeforeRerun = (id: string) => {
    if (byId.get(id)?.type !== 'code') return false;
    const before = reachableFrom(graph, startAt, id);
    for (const r of before) if (readsOf(byId.get(r)!).has(id)) return true;
    return false;
  };
  return {
    vars: { ...(prev.vars ?? {}) },
    nodes: Object.fromEntries(Object.entries(prev.nodes ?? {}).filter(([id]) => !ahead.has(id) || readBeforeRerun(id))),
  };
}

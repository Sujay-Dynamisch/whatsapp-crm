// ============================================================
// Cloud Functions (2nd gen, Node 22) for scheduled broadcasts.
//
//   armBroadcast        ← Cloud Scheduler (T-2 min, one job per broadcast)
//   executeBroadcast    ← Cloud Tasks (exactly T, plus continuations)
//   reconcileBroadcasts ← Cloud Scheduler (*/5 min safety net)
//
// All three are deployed with --no-allow-unauthenticated: Cloud Run
// verifies the caller's Google-signed OIDC token and only the invoker
// service account holds roles/run.invoker. The optional shared-secret
// header is defence in depth on top of that.
//
//   windowKeepalive     ← Cloud Scheduler (*/5 min) — 24h-window check-ins
//   journeyTick         ← Cloud Scheduler (every minute) — journey waits / timeouts,
//                         plus the external lead sync (src/lib/lead-sync) and
//                         callback follow-ups (src/lib/callbacks/followups)
//
// Plain exported (req, res) handlers — the Node runtime wraps them in
// the Functions Framework automatically, so no runtime dependency.
// Bundled with esbuild from the app's own src/ (see build.mjs).
// ============================================================

import { timingSafeEqual } from 'crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import {
  readSchedulingConfig,
  SCHEDULER_SECRET_HEADER,
  type SchedulingConfig,
} from '@/lib/broadcast-scheduling/config';
import { createGcpBackend, type SchedulingBackend } from '@/lib/broadcast-scheduling/gcp-backend';
import {
  handleArm,
  handleExecute,
  handleLimitedRetries,
  handleReconcile,
  isArmPayload,
  isExecutePayload,
  type HandlerOutcome,
} from '@/lib/broadcast-scheduling/execute';
import { runWindowKeepalive } from '@/lib/conversations/window-keepalive';
import { ENGINE_VERSION, runJourneyTick, runWebinarMoves } from '@/lib/journeys/engine';
import { liveJourneyDeps } from '@/lib/journeys/dispatch';
import { runWebinarGapAlerts } from '@/lib/webinars/gap';
import { runCallbackFollowUps } from '@/lib/callbacks/followups';
import { runScheduledResends } from '@/lib/failed-messages/service';
import { TICK_HEARTBEAT, recordHeartbeat, runDailySummaries } from '@/lib/health/health';
import { runLeadSync } from '@/lib/lead-sync/registrations';
import { runWhatsAppMonitor } from '@/lib/whatsapp/monitor';

// Shared app modules (flows/ai admin clients used by engineSendText)
// read the Next.js variable name.
process.env.NEXT_PUBLIC_SUPABASE_URL ??= process.env.SUPABASE_URL;

interface Req {
  method?: string;
  body?: unknown;
  headers: Record<string, string | string[] | undefined>;
}
interface Res {
  status(code: number): Res;
  json(body: unknown): void;
}

let services: { db: SupabaseClient; cfg: SchedulingConfig; backend: SchedulingBackend } | null =
  null;

function getServices() {
  if (!services) {
    const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
    const cfg = readSchedulingConfig();
    services = {
      db: createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } }),
      cfg,
      backend: createGcpBackend(cfg),
    };
  }
  return services;
}

function header(req: Req, name: string): string | undefined {
  const v = req.headers[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
}

function secretOk(req: Req, expected: string | null): boolean {
  if (!expected) return true;
  const got = Buffer.from(header(req, SCHEDULER_SECRET_HEADER) ?? '');
  const want = Buffer.from(expected);
  return got.length === want.length && timingSafeEqual(got, want);
}

function parseBody(req: Req): unknown {
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body);
    } catch {
      return null;
    }
  }
  if (Buffer.isBuffer(req.body)) {
    try {
      return JSON.parse(req.body.toString('utf8'));
    } catch {
      return null;
    }
  }
  return req.body;
}

/**
 * HTTP status per outcome. Only 'busy' and thrown errors are non-2xx:
 * those are the cases where Cloud Tasks / Scheduler SHOULD retry.
 * Skips are 200 so a stale trigger is acknowledged and dropped.
 */
function send(res: Res, result: HandlerOutcome) {
  res.status(result.outcome === 'busy' ? 503 : 200).json(result);
}

function guard(req: Req, res: Res): ReturnType<typeof getServices> | null {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'POST only' });
    return null;
  }
  const s = getServices();
  if (!secretOk(req, s.cfg.sharedSecret)) {
    res.status(401).json({ error: 'unauthorized' });
    return null;
  }
  return s;
}

export async function armBroadcast(req: Req, res: Res): Promise<void> {
  try {
    const s = guard(req, res);
    if (!s) return;
    const payload = parseBody(req);
    if (!isArmPayload(payload)) {
      res.status(400).json({ error: 'expected { broadcastId, version }' });
      return;
    }
    const result = await handleArm(s.db, s.backend, s.cfg, payload);
    console.log(JSON.stringify({ fn: 'armBroadcast', ...payload, ...result }));
    send(res, result);
  } catch (err) {
    console.error('[armBroadcast]', err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'internal' });
  }
}

export async function executeBroadcast(req: Req, res: Res): Promise<void> {
  try {
    const s = guard(req, res);
    if (!s) return;
    const payload = parseBody(req);
    if (!isExecutePayload(payload)) {
      // 200, not 400: a malformed task will never become well-formed,
      // and a 4xx would just be retried by Cloud Tasks until max-attempts.
      res.status(200).json({ outcome: 'skipped', reason: 'bad_payload' });
      return;
    }
    const retryCount = Number(header(req, 'x-cloudtasks-taskretrycount') ?? 0) || 0;
    const result = await handleExecute(s.db, s.backend, s.cfg, payload, { retryCount });
    console.log(JSON.stringify({ fn: 'executeBroadcast', ...payload, retryCount, ...result }));
    send(res, result);
  } catch (err) {
    console.error('[executeBroadcast]', err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'internal' });
  }
}

export async function reconcileBroadcasts(req: Req, res: Res): Promise<void> {
  try {
    const s = guard(req, res);
    if (!s) return;
    const report = await handleReconcile(s.db, s.backend, s.cfg);
    // 131049 automatic retries (migration 048) ride the same 5-minute
    // schedule; a failure here must not hide the reconcile result.
    const retries = await handleLimitedRetries(s.db).catch((err) => ({
      error: err instanceof Error ? err.message : String(err),
    }));
    console.log(JSON.stringify({ fn: 'reconcileBroadcasts', ...report, retries }));
    res.status(200).json({ ...report, retries });
  } catch (err) {
    console.error('[reconcileBroadcasts]', err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'internal' });
  }
}

export async function windowKeepalive(req: Req, res: Res): Promise<void> {
  try {
    const s = guard(req, res);
    if (!s) return;
    const report = await runWindowKeepalive(s.db);
    // "Reply soon" alerts for chats whose 24 h window is about to close
    // with the customer's message unanswered (migration 065).
    const { data: windowAlerts, error: alertErr } = await s.db.rpc('claim_window_closing_alerts');
    if (alertErr) console.error('[windowKeepalive] window alerts:', alertErr.message);
    console.log(JSON.stringify({ fn: 'windowKeepalive', ...report, windowAlerts: windowAlerts ?? 0 }));
    res.status(200).json(report);
  } catch (err) {
    console.error('[windowKeepalive]', err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'internal' });
  }
}

export async function journeyTick(req: Req, res: Res): Promise<void> {
  try {
    const s = guard(req, res);
    if (!s) return;
    // Per-step time (ms) in the summary log, to see where a tick spends it.
    const ms: Record<string, number> = {};
    const timed = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
      const t0 = Date.now();
      try {
        return await fn();
      } finally {
        ms[name] = Date.now() - t0;
      }
    };
    const errOf = (err: unknown) => ({ error: err instanceof Error ? err.message : String(err) });
    // Import new external registrations first so their journeys start
    // this tick. A source outage must not block journey processing.
    const leadSync = await timed('leadSync', () => runLeadSync(s.db)).catch(errOf);
    // Webinar Schedule: move leads off cancelled / re-timed sessions before
    // the due reminders run, so nobody gets a reminder for a dead session.
    const webinarMoves = await timed('webinarMoves', () => runWebinarMoves(s.db, liveJourneyDeps)).catch(errOf);
    // Webinar Schedule: remind admins (1 PM / 2 PM IST, and while leads are
    // queued) to add the next session when it is missing.
    const webinarGapAlerts = await timed('webinarGapAlerts', () => runWebinarGapAlerts(s.db)).catch(errOf);
    const report = await timed('journeys', () => runJourneyTick(s.db, liveJourneyDeps));
    // Callback reminders (4h) and the 48h "No answer" → nurture rule.
    const callbacks = await timed('callbacks', () => runCallbackFollowUps(s.db, liveJourneyDeps)).catch(errOf);
    // Failed messages page: resends scheduled for now; daily health summary.
    const resends = await timed('resends', () => runScheduledResends(s.db, liveJourneyDeps)).catch(errOf);
    const health = await timed('health', () => runDailySummaries(s.db)).catch(errOf);
    // Last: proves this tick ran end to end (the app warns after 10 min without).
    await timed('heartbeat', () => recordHeartbeat(s.db, TICK_HEARTBEAT, { claimed: report.claimed, errors: report.errors.length, engine: ENGINE_VERSION }));
    // After the heartbeat: a slow Meta must not look like a stopped scheduler.
    const whatsapp = await timed('whatsapp', () => runWhatsAppMonitor(s.db)).catch(errOf);
    console.log(JSON.stringify({ fn: 'journeyTick', ms, ...report, webinarMoves, webinarGapAlerts, leadSync, callbacks, resends, health, whatsapp }));
    res.status(200).json(report);
  } catch (err) {
    console.error('[journeyTick]', err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'internal' });
  }
}

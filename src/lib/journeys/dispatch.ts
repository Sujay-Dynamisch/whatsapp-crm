// ============================================================
// Journey triggers + production dependencies (migration 050).
//
// Called from the webhook (first message, reply, button tap) and from
// the automation trigger fan-out (new contact, tag added). Best effort:
// never throws into the caller — a journey problem must not break
// message handling.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import { accountHasFeature } from '@/lib/features-server';
import { engineSendTemplate, engineSendText } from '@/lib/automations/meta-send';
import { engineSendInteractiveButtons, engineSendInteractiveList, engineSendMedia } from '@/lib/flows/meta-send';
import { addContactTagIfAbsent } from '@/lib/contacts/tag-write';

import { findTrigger, type JourneyTriggerType, type TriggerConfig } from './graph';
import { sendJourneyFallbacks } from './messages';
import {
  enrollContact,
  ensureConversation,
  resumeLateMenuTap,
  resumeOnReply,
  startContext,
  type JourneyDeps,
  type JourneyRow,
} from './engine';

export const liveJourneyDeps: JourneyDeps = {
  now: () => new Date(),
  async sendTemplate(ctx, cfg) {
    return engineSendTemplate({
      accountId: ctx.accountId,
      userId: ctx.userId,
      conversationId: ctx.conversationId,
      contactId: ctx.contactId,
      templateName: cfg.template_name,
      language: cfg.language,
      params: cfg.params ?? [],
    });
  },
  async sendText(ctx, text) {
    return engineSendText({
      accountId: ctx.accountId,
      userId: ctx.userId,
      conversationId: ctx.conversationId,
      contactId: ctx.contactId,
      text,
    });
  },
  async sendMedia(ctx, cfg) {
    return engineSendMedia({
      accountId: ctx.accountId,
      userId: ctx.userId,
      conversationId: ctx.conversationId,
      contactId: ctx.contactId,
      kind: cfg.media_type,
      link: cfg.url,
      caption: cfg.caption,
      filename: cfg.filename,
    });
  },
  async sendButtons(ctx, cfg) {
    return engineSendInteractiveButtons({
      accountId: ctx.accountId,
      userId: ctx.userId,
      conversationId: ctx.conversationId,
      contactId: ctx.contactId,
      bodyText: cfg.text,
      buttons: cfg.buttons,
      headerText: cfg.header,
      footerText: cfg.footer,
    });
  },
  async sendList(ctx, cfg) {
    return engineSendInteractiveList({
      accountId: ctx.accountId,
      userId: ctx.userId,
      conversationId: ctx.conversationId,
      contactId: ctx.contactId,
      bodyText: cfg.text,
      buttonLabel: cfg.button,
      sections: [{ rows: cfg.rows }],
      headerText: cfg.header,
      footerText: cfg.footer,
    });
  },
  async addTag(ctx, tagId) {
    // Plain write: a journey adding a tag does not re-fan-out tag_added
    // here, which keeps journey ↔ automation chains bounded.
    const { supabaseAdmin } = await import('@/lib/flows/admin-client');
    await addContactTagIfAbsent(supabaseAdmin(), {
      accountId: ctx.accountId,
      contactId: ctx.contactId,
      tagId,
    });
  },
};

export interface JourneyTriggerInput {
  accountId: string;
  contactId: string;
  trigger: JourneyTriggerType;
  tagId?: string;
  buttonText?: string;
  /** inbound_message: the customer's text. */
  text?: string;
  /** contact_created: 'api' (public API) or 'whatsapp' (inbox auto-created on a first message). */
  source?: 'api' | 'whatsapp';
  /** Extra trigger data for the run ({{ trigger.… }}), e.g. the website registration id. */
  data?: Record<string, unknown>;
}

/** Does this journey's trigger config match the event? */
export function triggerMatches(journey: Pick<JourneyRow, 'trigger_config'>, input: JourneyTriggerInput): boolean {
  const cfg = journey.trigger_config ?? {};
  if (input.trigger === 'contact_created') {
    const want = cfg.contact_source;
    return want !== 'api' && want !== 'whatsapp' ? true : want === input.source;
  }
  if (input.trigger === 'tag_added') return Boolean(cfg.tag_id) && cfg.tag_id === input.tagId;
  if (input.trigger === 'button_clicked') {
    const want = cfg.button_text?.trim().toLowerCase();
    return !want || want === input.buttonText?.trim().toLowerCase();
  }
  if (input.trigger === 'inbound_message') {
    const keyword = cfg.keyword?.trim().toLowerCase();
    if (!keyword) return true;
    const text = (input.text ?? '').trim().toLowerCase();
    return cfg.match_type === 'exact' ? text === keyword : text.includes(keyword);
  }
  return true;
}

export async function dispatchJourneyTrigger(
  db: SupabaseClient,
  input: JourneyTriggerInput,
  deps: JourneyDeps = liveJourneyDeps
): Promise<number> {
  try {
    if (!(await accountHasFeature(db, input.accountId, 'journeys'))) return 0;
    const { data } = await db
      .from('journeys')
      .select('*')
      .eq('account_id', input.accountId)
      .eq('status', 'active')
      .eq('trigger_type', input.trigger);

    let enrolled = 0;
    for (const journey of (data ?? []) as JourneyRow[]) {
      if (!triggerMatches(journey, input)) continue;
      const r = await enrollContact(
        db,
        journey,
        input.contactId,
        deps,
        startContext(input.trigger, {
          ...(input.data ?? {}),
          ...(input.tagId ? { tag_id: input.tagId } : {}),
          ...(input.buttonText ? { button_text: input.buttonText } : {}),
          ...(input.text !== undefined ? { text: input.text } : {}),
        })
      );
      if (r.enrolled) enrolled++;
    }
    return enrolled;
  } catch (err) {
    console.error('[journeys] trigger dispatch failed:', err instanceof Error ? err.message : err);
    return 0;
  }
}

export interface ReregistrationInput {
  accountId: string;
  contactId: string;
  /** The registration's id at the source — a run is started once per registration. */
  registrationId: string;
  /** When they registered (ISO). Registrations older than the contact's latest run are ignored. */
  registeredAt: string;
}

/**
 * An existing contact registered again (website lead sync): restart the
 * account's "contact created (API)" journeys for them, so they get the
 * confirmation and reminders for their new webinar.
 *
 * Skipped when the contact opted out or carries one of the journey's
 * exit tags (paid / closed), when this registration already started a
 * run, or when the registration is older than their latest run (the
 * lead sync re-reads the last hour every minute). A run that is
 * executing a step right now is left alone; the next sync retries.
 * Never throws.
 */
/** A re-registration this long after their last journey started = a new lead. */
const FRESH_AFTER_MS = 15 * 24 * 3600e3;
/** Funnel state cleared for a returning lead (plus each journey's exit tags). */
const FUNNEL_RESET_TAGS = new Set(['paid', 'customer', 'manually_closed', 'closed_lost', 'payment_link_sent', 'callback_requested', 'opt_out_review']);

export async function restartJourneysOnReregistration(
  db: SupabaseClient,
  input: ReregistrationInput,
  deps: JourneyDeps = liveJourneyDeps
): Promise<number> {
  try {
    if (!(await accountHasFeature(db, input.accountId, 'journeys'))) return 0;
    const registeredAt = Date.parse(input.registeredAt);
    if (!input.registrationId || !Number.isFinite(registeredAt)) return 0;

    const { data: journeys } = await db
      .from('journeys')
      .select('*')
      .eq('account_id', input.accountId)
      .eq('status', 'active')
      .eq('trigger_type', 'contact_created');
    const matching = ((journeys ?? []) as JourneyRow[]).filter((j) =>
      triggerMatches(j, { accountId: input.accountId, contactId: input.contactId, trigger: 'contact_created', source: 'api' })
    );
    if (!matching.length) return 0;

    const { data: tagRows } = await db.from('contact_tags').select('tag_id, tags(name)').eq('contact_id', input.contactId);
    const tags = (tagRows ?? []) as { tag_id: string; tags?: { name?: string } | { name?: string }[] | null }[];
    const tagName = (r: (typeof tags)[number]) => ((Array.isArray(r.tags) ? r.tags[0] : r.tags)?.name ?? '').trim().toLowerCase();
    const optOut = tags.find((r) => tagName(r) === 'unsubscribe');

    // Back 15+ days after their last journey started (paid, closed, lost or
    // opted out since) and registered again on the website = a fresh opt-in:
    // a new lead. Clear the funnel tags — and STOP / unsubscribe — so the
    // journey starts over. Within 15 days an opt-out still blocks.
    const { data: lastRun } = await db
      .from('journey_enrollments')
      .select('entered_at')
      .eq('contact_id', input.contactId)
      .order('entered_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    // A customer who was never in the journey: count from when they paid.
    const { data: conv } = await db.from('conversions').select('converted_at').eq('contact_id', input.contactId).maybeSingle();
    const since = Math.max(Date.parse(String(lastRun?.entered_at ?? '')) || 0, Date.parse(String(conv?.converted_at ?? '')) || 0);
    const fresh = !since || registeredAt - since >= FRESH_AFTER_MS;
    if (optOut && !fresh) return 0;
    if (fresh) {
      const exitIds = new Set(
        matching.flatMap((j) => (findTrigger(j.graph)?.config as TriggerConfig | undefined)?.exit_tag_ids ?? [])
      );
      const reset = tags
        .filter((r) => exitIds.has(r.tag_id) || FUNNEL_RESET_TAGS.has(tagName(r)) || r === optOut)
        .map((r) => r.tag_id);
      if (reset.length) {
        await db.from('contact_tags').delete().eq('contact_id', input.contactId).in('tag_id', reset);
        tags.splice(0, tags.length, ...tags.filter((r) => !reset.includes(r.tag_id)));
      }
    }

    let started = 0;
    for (const journey of matching) {
      const exitIds = (findTrigger(journey.graph)?.config as TriggerConfig | undefined)?.exit_tag_ids ?? [];
      if (tags.some((r) => exitIds.includes(r.tag_id))) continue;

      const { data: runs } = await db
        .from('journey_enrollments')
        .select('id, status, entered_at, context')
        .eq('journey_id', journey.id)
        .eq('contact_id', input.contactId);
      const list = (runs ?? []) as { id: string; status: string; entered_at: string; context?: Record<string, unknown> | null }[];
      const regId = (r: (typeof list)[number]) =>
        ((r.context?.trigger_data ?? {}) as Record<string, unknown>).registration_id;
      if (list.some((r) => regId(r) === input.registrationId)) continue;
      const latest = Math.max(0, ...list.map((r) => Date.parse(r.entered_at) || 0));
      if (registeredAt <= latest) continue;
      if (list.some((r) => r.status === 'active')) continue; // mid-step; retried next sync

      // End the old run (only a parked one, atomically) before starting fresh.
      const live = list.filter((r) => r.status === 'waiting').map((r) => r.id);
      if (live.length) {
        await db
          .from('journey_enrollments')
          .update({
            status: 'exited',
            wait_kind: null,
            locked_at: null,
            last_error: 'Registered again — restarted',
            completed_at: deps.now().toISOString(),
          })
          .in('id', live)
          .eq('status', 'waiting');
      }

      const r = await enrollContact(
        db,
        journey,
        input.contactId,
        deps,
        startContext('contact_created', {
          source: 'api',
          reregistered: true,
          registration_id: input.registrationId,
          registered_at: input.registeredAt,
        }),
        { reentry: true }
      );
      if (r.enrolled) started++;
    }
    return started;
  } catch (err) {
    console.error('[journeys] re-registration restart failed:', err instanceof Error ? err.message : err);
    return 0;
  }
}

/**
 * Every inbound customer message: resume replies (with the reply text
 * as {{ reply.text }}), then start message / keyword and button
 * journeys.
 *
 * Returns true when a journey handled the message (resumed a reply
 * wait, re-sent a fallback, or started a run). The journey's own
 * predefined replies then answer it, so the caller skips the AI
 * auto-reply — no double answer and no LLM tokens spent.
 */
export async function dispatchJourneyInbound(
  db: SupabaseClient,
  args: { accountId: string; contactId: string; buttonText?: string | null; text?: string | null },
  deps: JourneyDeps = liveJourneyDeps
): Promise<boolean> {
  try {
    if (!(await accountHasFeature(db, args.accountId, 'journeys'))) return false;
    const text = args.text ?? args.buttonText ?? '';
    // The 24-hour window just opened: re-send undelivered journey
    // templates (e.g. Meta's 131049 "healthy ecosystem engagement") as text.
    const fellBack = await sendJourneyFallbacks(
      db,
      { accountId: args.accountId, contactId: args.contactId, inboundText: text, now: deps.now() },
      async (row, body) => {
        const { data: j } = await db.from('journeys').select('created_by').eq('id', row.journey_id).maybeSingle();
        const userId = (j?.created_by as string | null) ?? null;
        return deps.sendText(
          {
            accountId: args.accountId,
            userId: userId ?? '',
            contactId: args.contactId,
            conversationId: await ensureConversation(db, args.accountId, args.contactId, userId),
          },
          body
        );
      }
    );
    let handled = fellBack.size > 0;
    // No text and no button (a photo / video / voice note without caption,
    // e.g. a payment screenshot): not an answer to a menu — leave it for
    // the AI instead of resuming a "wait for reply" step with "" (which
    // fell through to the FAQ menu / "Please reply with 1–4").
    if (text.trim() || args.buttonText) {
      handled =
        (await resumeOnReply(db, args.accountId, args.contactId, deps, { text, button: args.buttonText ?? null }, fellBack)) > 0 ||
        handled;
    }
    // A button tapped (or a check-in number typed) right after another
    // answer — e.g. "Ready to Join" then "2": the run is still busy with the
    // first one. Wait for it to park, then hand it this one; if it has
    // moved past the menu, resume it at the menu so this answer gets the
    // journey's reply too (a typed number only right after the check-in).
    if (!handled && (args.buttonText || text.trim())) {
      for (let i = 0; i < 26; i++) {
        const { count: busy } = await db
          .from('journey_enrollments')
          .select('id', { count: 'exact', head: true })
          .eq('account_id', args.accountId)
          .eq('contact_id', args.contactId)
          .eq('status', 'active');
        if (!busy) break;
        await new Promise((r) => setTimeout(r, 750));
      }
      const tap = { text, button: args.buttonText ?? null };
      handled = (await resumeOnReply(db, args.accountId, args.contactId, deps, tap, fellBack)) > 0;
      if (!handled) handled = (await resumeLateMenuTap(db, args.accountId, args.contactId, deps, tap)) > 0;
    }
    // A lost lead writing back: tell the team and restart the menu (no live run took the message).
    if (!handled) {
      const { reviveLostLead } = await import('./revive');
      handled = (await reviveLostLead(db, { accountId: args.accountId, contactId: args.contactId, text }, deps)) === 'restarted';
    }
    handled =
      (await dispatchJourneyTrigger(
        db,
        { accountId: args.accountId, contactId: args.contactId, trigger: 'inbound_message', text },
        deps
      )) > 0 || handled;
    if (args.buttonText) {
      handled =
        (await dispatchJourneyTrigger(
          db,
          { accountId: args.accountId, contactId: args.contactId, trigger: 'button_clicked', buttonText: args.buttonText },
          deps
        )) > 0 || handled;
    }
    return handled;
  } catch (err) {
    console.error('[journeys] inbound dispatch failed:', err instanceof Error ? err.message : err);
    return false;
  }
}

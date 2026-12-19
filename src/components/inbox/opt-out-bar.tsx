"use client";

import { useCallback, useEffect, useState } from "react";
import { Ban, CircleHelp, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { OPT_OUT_CHANGED, setOptOut, type OptOutAction } from "@/lib/contacts/opt-out-client";
import { OPT_OUT_REVIEW_TAG, UNSUBSCRIBE_TAG_NAME } from "@/lib/contacts/unsubscribe";
import { createClient } from "@/lib/supabase/client";

type State = "none" | "review" | "opted_out";

/**
 * Above the messages: the lead's opt-out state, and the buttons to decide
 * it. Amber = the AI wasn't sure and asks the caller; red = opted out.
 */
export function OptOutBar({
  contactId,
  messageCount,
  onChanged,
}: {
  contactId: string;
  /** Re-reads the tags when a message arrives (the AI may have just marked it). */
  messageCount: number;
  onChanged?: () => void;
}) {
  const t = useTranslations("Inbox.optOut");
  const [loaded, setLoaded] = useState<{ contactId: string; state: State } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await createClient().from("contact_tags").select("tags(name)").eq("contact_id", contactId);
    if (error) return;
    const names = ((data ?? []) as { tags: { name?: string } | { name?: string }[] | null }[]).map((r) =>
      ((Array.isArray(r.tags) ? r.tags[0] : r.tags)?.name ?? "").trim().toLowerCase()
    );
    setLoaded({
      contactId,
      state: names.includes(UNSUBSCRIBE_TAG_NAME) ? "opted_out" : names.includes(OPT_OUT_REVIEW_TAG) ? "review" : "none",
    });
  }, [contactId]);

  useEffect(() => {
    void load();
    window.addEventListener(OPT_OUT_CHANGED, load);
    return () => window.removeEventListener(OPT_OUT_CHANGED, load);
  }, [load, messageCount]);

  // Never show the previous chat's state while this one loads.
  if (!loaded || loaded.contactId !== contactId) return null;
  const { state } = loaded;

  const act = async (action: OptOutAction) => {
    setBusy(true);
    try {
      await setOptOut(contactId, action);
      toast.success(t(action === "opt_out" ? "doneOptOut" : action === "keep" ? "doneKeep" : "doneResubscribe"));
      onChanged?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("failed"));
    } finally {
      setBusy(false);
    }
  };
  const button = (action: OptOutAction, label: string) => (
    <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(action)} className="h-7 text-xs">
      {busy && <Loader2 className="mr-1 h-3 w-3 animate-spin" />}
      {label}
    </Button>
  );

  if (state === "none") {
    return (
      <div className="flex justify-end border-b border-border px-4 py-1">
        <button
          type="button"
          disabled={busy}
          onClick={() => void act("opt_out")}
          title={t("markHint")}
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-red-500 disabled:opacity-60"
        >
          <Ban className="h-3 w-3" />
          {t("mark")}
        </button>
      </div>
    );
  }

  const review = state === "review";
  return (
    <div
      className={
        review
          ? "flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-700 dark:text-amber-300"
          : "flex flex-wrap items-center justify-between gap-2 border-b border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-600 dark:text-red-300"
      }
    >
      <div className="flex min-w-0 items-center gap-2">
        {review ? <CircleHelp className="h-4 w-4 shrink-0" /> : <Ban className="h-4 w-4 shrink-0" />}
        <span>
          <strong>{t(review ? "reviewTitle" : "optedOutTitle")}</strong> {t(review ? "reviewText" : "optedOutText")}
        </span>
      </div>
      <div className="flex gap-2">
        {review ? (
          <>
            {button("opt_out", t("confirm"))}
            {button("keep", t("keep"))}
          </>
        ) : (
          button("resubscribe", t("resubscribe"))
        )}
      </div>
    </div>
  );
}

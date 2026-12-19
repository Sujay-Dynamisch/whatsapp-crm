"use client";

// Owners / admins (migration 118): a strip on every page when WhatsApp can't
// send — or soon won't: access token expired / expiring, Meta's unpaid
// balance near its limit, or Meta declining messages. Nothing otherwise.

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { AlertTriangle } from "lucide-react";

import { confirmDialog } from "@/components/ui/confirm-dialog";
import { useAuth } from "@/hooks/use-auth";
import { formatMoney, useWhatsAppMonitor } from "@/hooks/use-whatsapp-monitor";
import { cn } from "@/lib/utils";

export const META_BILLING_URL = "https://business.facebook.com/billing_hub";

const link = "shrink-0 font-medium underline underline-offset-2 disabled:opacity-50";

function Strip({ red, children, actions }: { red: boolean; children: React.ReactNode; actions: React.ReactNode }) {
  return (
    <div
      role="alert"
      className={cn(
        "mb-4 flex flex-wrap items-start gap-x-4 gap-y-1 rounded-xl border px-3 py-2 text-sm",
        red
          ? "border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300"
          : "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300",
      )}
    >
      <div className="flex min-w-0 flex-1 basis-64 items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
        <p>{children}</p>
      </div>
      <div className="flex gap-4">{actions}</div>
    </div>
  );
}

export function WhatsAppBanner() {
  const t = useTranslations("WhatsAppMonitor");
  const { canManageMembers } = useAuth();
  const { data, act } = useWhatsAppMonitor(canManageMembers);
  const [busy, setBusy] = useState(false);
  if (!canManageMembers || !data) return null;

  const { token, bill } = data;
  const billAlert = bill.level === "warn" || bill.level === "limit" || bill.level === "declined";
  const amounts = { balance: formatMoney(bill.balance, bill.currency), limit: formatMoney(bill.limit, bill.currency) };

  const markPaid = async () => {
    const ok = await confirmDialog({ title: t("paidTitle"), description: t("paidDesc"), confirmLabel: t("markPaid") });
    if (!ok) return;
    setBusy(true);
    try {
      await act({ action: "mark_paid" });
      toast.success(t("paidDone"));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {(token.state === "invalid" || (token.state === "expiring" && token.expires_at)) && (
        <Strip red={token.state === "invalid"} actions={<Link href="/settings?tab=whatsapp" className={link}>{t("updateToken")}</Link>}>
          {token.state === "invalid"
            ? t("tokenInvalid")
            : t("tokenExpiring", { date: new Date(token.expires_at!).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) })}
        </Strip>
      )}
      {billAlert && (
        <Strip
          red={bill.level !== "warn"}
          actions={
            <>
              <a href={META_BILLING_URL} target="_blank" rel="noopener noreferrer" className={link}>{t("payInMeta")}</a>
              <button type="button" className={link} onClick={markPaid} disabled={busy}>{t("markPaid")}</button>
            </>
          }
        >
          {bill.level === "declined" ? t("billDeclined") : bill.level === "limit" ? t("billLimit", amounts) : t("billWarn", amounts)}
        </Strip>
      )}
    </>
  );
}

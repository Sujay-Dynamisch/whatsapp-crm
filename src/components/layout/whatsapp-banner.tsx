"use client";

// Owners / admins (migration 118): a pill in the header, next to the
// priority callbacks, when WhatsApp can't send — or soon won't: access token
// expired / expiring, Meta's unpaid balance near its limit, or Meta declining
// messages. Opens Settings → WhatsApp, which has the details and the actions.
// Nothing otherwise.

import Link from "next/link";
import { useTranslations } from "next-intl";
import { AlertTriangle } from "lucide-react";

import { useAuth } from "@/hooks/use-auth";
import { formatMoney, useWhatsAppMonitor } from "@/hooks/use-whatsapp-monitor";
import { cn } from "@/lib/utils";

export const META_BILLING_URL = "https://business.facebook.com/billing_hub";

function Pill({ red, label, detail }: { red: boolean; label: string; detail: string }) {
  return (
    <Link
      href="/settings?tab=whatsapp"
      title={detail}
      aria-label={detail}
      className={cn(
        "ml-2 flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold text-white shadow-sm transition-colors",
        red ? "bg-red-500 hover:bg-red-500/90" : "bg-amber-500 hover:bg-amber-500/90",
      )}
    >
      <AlertTriangle className="size-3.5" />
      {/* Icon only on small screens, so the header never overflows. */}
      <span className="hidden whitespace-nowrap md:inline">{label}</span>
    </Link>
  );
}

export function WhatsAppAlertPills() {
  const t = useTranslations("WhatsAppMonitor");
  const { canManageMembers } = useAuth();
  const { data } = useWhatsAppMonitor(canManageMembers);
  if (!canManageMembers || !data) return null;

  const { token, bill } = data;
  const amounts = { balance: formatMoney(bill.balance, bill.currency), limit: formatMoney(bill.limit, bill.currency) };
  const date = token.expires_at
    ? new Date(token.expires_at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })
    : "";

  return (
    <>
      {token.state === "invalid" && <Pill red label={t("pillTokenInvalid")} detail={t("tokenInvalid")} />}
      {token.state === "expiring" && date && (
        <Pill red={false} label={t("pillTokenExpiring", { date })} detail={t("tokenExpiring", { date })} />
      )}
      {bill.level === "declined" && <Pill red label={t("pillBillDeclined")} detail={t("billDeclined")} />}
      {bill.level === "limit" && <Pill red label={t("pillBill", amounts)} detail={t("billLimit", amounts)} />}
      {bill.level === "warn" && <Pill red={false} label={t("pillBill", amounts)} detail={t("billWarn", amounts)} />}
    </>
  );
}

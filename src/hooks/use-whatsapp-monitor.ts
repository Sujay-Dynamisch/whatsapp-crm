"use client";

import { useCallback, useEffect, useState } from "react";

import type { MonitorView } from "@/lib/whatsapp/monitor";

const POLL_MS = 2 * 60_000;
/** Fired after a change (token saved, marked as paid) so the strip and the card agree at once. */
const CHANGED = "whatsapp-monitor-changed";

export const whatsappMonitorChanged = () => window.dispatchEvent(new Event(CHANGED));

export function formatMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 0 }).format(amount);
  } catch {
    return `${currency} ${Math.round(amount)}`;
  }
}

/** Token + Meta balance state for owners/admins; null while loading or not allowed. */
export function useWhatsAppMonitor(enabled: boolean) {
  const [data, setData] = useState<MonitorView | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const load = async () => {
      const res = await fetch("/api/whatsapp/monitor").catch(() => null);
      if (!cancelled && res?.ok) setData(await res.json());
    };
    void load();
    const id = setInterval(() => document.visibilityState === "visible" && void load(), POLL_MS);
    const onChange = () => void load();
    window.addEventListener(CHANGED, onChange);
    return () => {
      cancelled = true;
      clearInterval(id);
      window.removeEventListener(CHANGED, onChange);
    };
  }, [enabled]);

  /** Throws with a readable message when the action failed. */
  const act = useCallback(async (body: Record<string, unknown>): Promise<MonitorView> => {
    const res = await fetch("/api/whatsapp/monitor", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
    setData(json);
    whatsappMonitorChanged();
    return json;
  }, []);

  return { data, act };
}

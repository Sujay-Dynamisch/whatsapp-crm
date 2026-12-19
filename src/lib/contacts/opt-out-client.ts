/** Browser side of /api/contacts/[id]/opt-out, shared by every opt-out button. */

export type OptOutAction = 'opt_out' | 'keep' | 'resubscribe';

/** Fired on `window` after a change, so every open panel re-reads the tags. */
export const OPT_OUT_CHANGED = 'contact-opt-out-changed';

export async function setOptOut(contactId: string, action: OptOutAction): Promise<void> {
  const res = await fetch(`/api/contacts/${contactId}/opt-out`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error || 'Could not update the opt-out');
  }
  window.dispatchEvent(new CustomEvent(OPT_OUT_CHANGED, { detail: contactId }));
}

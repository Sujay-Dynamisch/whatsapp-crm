'use client';

// "Assigned caller" on a contact profile (Contacts sheet + inbox sidebar).
// Everyone with caller management sees who owns the lead; people who can
// edit Callers can change it — the same audited move as the Callers page
// (POST /api/callers/reassign: history row + the new caller is notified).

import { useEffect, useState } from 'react';
import { Headset, Loader2 } from 'lucide-react';
import { toast } from 'sonner';

import { useAuth } from '@/hooks/use-auth';
import { createClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';

interface Props {
  contactId: string;
  callerId: string | null | undefined;
  onChanged?: (callerId: string | null) => void;
  className?: string;
}

export function AssignedCaller({ contactId, callerId, onChanged, className }: Props) {
  const { hasFeature, can, accountId } = useAuth();
  const enabled = hasFeature('caller_management');
  const canEdit = enabled && can('callers', 'edit');
  const [current, setCurrent] = useState<string | null>(callerId ?? null);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const [active, setActive] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => setCurrent(callerId ?? null), [callerId, contactId]);

  useEffect(() => {
    if (!enabled || !accountId) return;
    let alive = true;
    const db = createClient();
    void Promise.all([
      db.from('profiles').select('user_id, full_name, email').eq('account_id', accountId),
      db.from('callers').select('user_id, status').eq('account_id', accountId).eq('status', 'active'),
    ]).then(([p, c]) => {
      if (!alive) return;
      setNames(new Map((p.data ?? []).map((r) => [r.user_id as string, ((r.full_name as string) || (r.email as string) || 'Unknown').trim()])));
      setActive((c.data ?? []).map((r) => r.user_id as string));
    });
    return () => {
      alive = false;
    };
  }, [enabled, accountId]);

  if (!enabled) return null;

  const name = current ? (names.get(current) ?? 'Former member') : null;
  const options = [...active].sort((a, b) => (names.get(a) ?? '').localeCompare(names.get(b) ?? ''));

  async function change(to: string | null) {
    if (to === current) return;
    setSaving(true);
    try {
      const res = await fetch('/api/callers/reassign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contactId, toCallerId: to }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || 'Could not change the caller');
      setCurrent(to);
      onChanged?.(to);
      toast.success(to ? `Assigned to ${names.get(to) ?? 'caller'}` : 'Caller removed');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not change the caller');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={cn('flex items-center gap-2 text-xs', className)}>
      <Headset className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="text-muted-foreground">Caller:</span>
      {canEdit ? (
        <select
          aria-label="Assigned caller"
          value={current ?? ''}
          disabled={saving}
          onChange={(e) => void change(e.target.value || null)}
          className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring disabled:opacity-60"
        >
          <option value="">No caller</option>
          {current && !active.includes(current) && <option value={current}>{name} (inactive)</option>}
          {options.map((id) => (
            <option key={id} value={id}>
              {names.get(id) ?? 'Unknown'}
            </option>
          ))}
        </select>
      ) : (
        <span className={cn('font-medium', name ? 'text-foreground' : 'text-muted-foreground')}>{name ?? 'No caller'}</span>
      )}
      {saving && <Loader2 className="size-3 animate-spin text-muted-foreground" />}
    </div>
  );
}

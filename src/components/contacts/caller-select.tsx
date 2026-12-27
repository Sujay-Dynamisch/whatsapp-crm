'use client';

// Pick one of the account's active callers ('' = no caller).

import { useEffect, useState } from 'react';

import { useAuth } from '@/hooks/use-auth';
import { createClient } from '@/lib/supabase/client';

export function CallerSelect({ id, value, onChange, placeholder = 'No caller' }: { id?: string; value: string; onChange: (id: string) => void; placeholder?: string }) {
  const { accountId } = useAuth();
  const [callers, setCallers] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    if (!accountId) return;
    let alive = true;
    const db = createClient();
    void Promise.all([
      db.from('profiles').select('user_id, full_name, email').eq('account_id', accountId),
      db.from('callers').select('user_id').eq('account_id', accountId).eq('status', 'active'),
    ]).then(([p, c]) => {
      if (!alive) return;
      const active = new Set((c.data ?? []).map((r) => r.user_id as string));
      setCallers(
        (p.data ?? [])
          .filter((r) => active.has(r.user_id as string))
          .map((r) => ({ id: r.user_id as string, name: ((r.full_name as string) || (r.email as string) || 'Unknown').trim() }))
          .sort((a, b) => a.name.localeCompare(b.name))
      );
    });
    return () => {
      alive = false;
    };
  }, [accountId]);

  return (
    <select
      id={id}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
    >
      <option value="">{placeholder}</option>
      {callers.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </select>
  );
}

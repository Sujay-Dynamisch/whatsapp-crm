'use client';

import { useEffect, useState } from 'react';

import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';

/**
 * Is the signed-in member a scoped caller (086 my_caller_restricted)?
 * null while loading. Callers see only their own leads, and always get
 * the AI Playground even when their role hides the AI area.
 */
export function useCallerScoped(): boolean | null {
  const { user } = useAuth();
  const [scoped, setScoped] = useState<boolean | null>(null);
  useEffect(() => {
    if (!user) return;
    let alive = true;
    void createClient()
      .rpc('my_caller_restricted')
      .then(({ data, error }) => alive && setScoped(!error && data === true));
    return () => {
      alive = false;
    };
  }, [user]);
  return scoped;
}

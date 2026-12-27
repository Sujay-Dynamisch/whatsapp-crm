'use client';

// Which AI model is answering right now (main or backup), how many of the
// main model's daily requests are left (e.g. Groq free tier), and how many
// replies each model sent in the last 24 hours. Data: /api/ai/status.

import { useCallback, useEffect, useState } from 'react';
import { Activity, Loader2, RefreshCw } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

interface Quota {
  limit_requests: number | null;
  remaining_requests: number | null;
  reset_requests_at: string | null;
  last_ok_at: string | null;
  last_error_at: string | null;
  last_error: string | null;
  updated_at: string;
}
interface ModelInfo {
  label: string;
  model: string;
  replies_24h: number;
  status: Quota | null;
  down?: boolean;
}
interface Status {
  configured: boolean;
  answering?: 'primary' | 'fallback';
  primary?: ModelInfo;
  fallback?: ModelInfo | null;
  last_reply?: { label: string; model: string; at: string } | null;
}

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};

export function ModelStatusCard() {
  const [data, setData] = useState<Status | null>(null);
  const [hidden, setHidden] = useState(false);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/ai/status', { cache: 'no-store' });
      if (!res.ok) return setHidden(true);
      setData((await res.json()) as Status);
    } catch {
      setHidden(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const id = setInterval(() => document.visibilityState === 'visible' && void load(), 60_000);
    return () => clearInterval(id);
  }, [load]);

  if (hidden || (data && !data.configured)) return null;
  if (!data?.primary) {
    return (
      <Card className="mb-4">
        <CardContent className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Checking which model is answering…
        </CardContent>
      </Card>
    );
  }

  const p = data.primary;
  const fb = data.fallback;
  const onBackup = data.answering === 'fallback' && fb;
  const now = onBackup ? fb : p;
  const q = p.status;
  const hasQuota = q && q.limit_requests != null && q.remaining_requests != null;
  const pct = hasQuota ? Math.max(0, Math.min(100, (q.remaining_requests! / Math.max(1, q.limit_requests!)) * 100)) : 0;

  return (
    <Card className="mb-4">
      <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            <Activity className="h-4 w-4 text-primary" /> Model answering now
          </CardTitle>
          <CardDescription>
            Both models get the same instructions and the same chat history, so switching keeps the context.
          </CardDescription>
        </div>
        <Button variant="ghost" size="sm" onClick={() => void load()} disabled={loading} aria-label="Refresh">
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
        </Button>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
              onBackup ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400' : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
            }`}
          >
            {onBackup ? 'Backup model' : 'Main model'}
          </span>
          <span className="font-medium text-foreground">
            {now.label} · {now.model}
          </span>
          {data.last_reply && (
            <span className="text-xs text-muted-foreground">
              Last reply by {data.last_reply.label} · {data.last_reply.model}, {ago(data.last_reply.at)}
            </span>
          )}
        </div>

        <div className="rounded-lg border border-border/60 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium">Main: {p.label} · {p.model}</span>
            <span className="text-xs text-muted-foreground">{p.replies_24h} replies in 24 h</span>
          </div>
          {hasQuota ? (
            <>
              <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className={`h-full ${pct <= 10 ? 'bg-red-500' : pct <= 30 ? 'bg-amber-500' : 'bg-emerald-500'}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
              <p className="mt-1.5 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">
                  {q.remaining_requests} of {q.limit_requests}
                </span>{' '}
                daily requests left
                {q.reset_requests_at && q.remaining_requests! < q.limit_requests! && <> · fully back by {time(q.reset_requests_at)}</>}
                {' '}· checked {ago(q.updated_at)}. Background checks (intent, translation) run on the backup model.
              </p>
            </>
          ) : (
            <p className="mt-1.5 text-xs text-muted-foreground">Daily limit not known yet — it appears after the next AI reply.</p>
          )}
          {p.down && q?.last_error && (
            <p className="mt-1.5 text-xs text-amber-700 dark:text-amber-400">Last error: {q.last_error}</p>
          )}
        </div>

        {fb ? (
          <div className="rounded-lg border border-border/60 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium">Backup: {fb.label} · {fb.model}</span>
              <span className="text-xs text-muted-foreground">{fb.replies_24h} replies in 24 h</span>
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">Used only when the main model fails or runs out.</p>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">No backup model set — if the main model runs out, the AI stops replying.</p>
        )}
      </CardContent>
    </Card>
  );
}

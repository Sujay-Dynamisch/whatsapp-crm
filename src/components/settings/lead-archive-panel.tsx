'use client';

// Settings → Lead archive (migration 116). Finished leads idle 60+ days:
// their chat history is saved as a compressed CSV, then removed from the
// database. Contacts, tags and conversations stay.

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Archive, Download, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { confirmDialog } from '@/components/ui/confirm-dialog';

interface ArchiveRow {
  id: string;
  created_at: string;
  bytes: number;
  leads: number;
  messages: number;
  idle_days: number;
}

interface Preview {
  leads: number;
  messages: number;
  idleDays: number;
  more: boolean;
}

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function readError(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  return body.error || `Request failed (${res.status})`;
}

export function LeadArchivePanel() {
  const [rows, setRows] = useState<ArchiveRow[] | null>(null);
  const [canRun, setCanRun] = useState(false);
  const [canDownload, setCanDownload] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState<'preview' | 'run' | string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/archives');
      if (!res.ok) throw new Error(await readError(res));
      const data = (await res.json()) as { archives: ArchiveRow[]; canRun: boolean; canDownload: boolean };
      setRows(data.archives);
      setCanRun(data.canRun);
      setCanDownload(data.canDownload);
    } catch (e) {
      toast.error((e as Error).message || 'Could not load archives');
      setRows([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const post = async (action: 'preview' | 'run') => {
    const res = await fetch('/api/archives', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    if (!res.ok) throw new Error(await readError(res));
    return res.json();
  };

  const onPreview = async () => {
    setBusy('preview');
    try {
      setPreview((await post('preview')) as Preview);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const onRun = async () => {
    if (!preview || preview.leads === 0) return;
    const ok = await confirmDialog({
      title: `Archive ${preview.leads} leads?`,
      description: `${preview.messages} old messages will be saved to a compressed CSV file and then removed from the chat screen. The leads, their tags and conversations stay. You can download the file here any time.`,
      confirmLabel: 'Archive',
      destructive: true,
    });
    if (!ok) return;
    setBusy('run');
    try {
      const r = (await post('run')) as Preview;
      toast.success(`Archived ${r.leads} leads (${r.messages} messages)${r.more ? '. More are waiting — run again.' : ''}`);
      setPreview(null);
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const onDownload = async (id: string) => {
    setBusy(id);
    try {
      const res = await fetch(`/api/archives/${id}/download`);
      if (!res.ok) throw new Error(await readError(res));
      const { url } = (await res.json()) as { url: string };
      window.location.assign(url);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Archive className="size-4" /> Lead archive
        </CardTitle>
        <CardDescription>
          Leads with no messages for 60+ days, not in an active journey, with no open callback and no payment, can be
          archived. Their chat history is saved as a compressed CSV file and removed from the database to keep it small.
          The lead, its tags and its conversation stay.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {canRun && (
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="outline" onClick={onPreview} disabled={busy !== null}>
              {busy === 'preview' && <Loader2 className="mr-2 size-4 animate-spin" />}
              Check what can be archived
            </Button>
            {preview && (
              <>
                <span className="text-sm text-muted-foreground">
                  {preview.leads === 0
                    ? 'Nothing to archive right now.'
                    : `${preview.leads} leads, ${preview.messages} messages${preview.more ? ' (first batch)' : ''}`}
                </span>
                {preview.leads > 0 && (
                  <Button variant="destructive" onClick={onRun} disabled={busy !== null}>
                    {busy === 'run' && <Loader2 className="mr-2 size-4 animate-spin" />}
                    Archive now
                  </Button>
                )}
              </>
            )}
          </div>
        )}

        {rows === null ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No archive files yet.</p>
        ) : (
          <ul className="divide-y rounded-md border">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <span>
                  {new Date(r.created_at).toLocaleString()} · {r.leads} leads · {r.messages} messages · {size(r.bytes)}
                </span>
                {canDownload && (
                  <Button size="sm" variant="ghost" onClick={() => onDownload(r.id)} disabled={busy !== null}>
                    {busy === r.id ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}
                    <span className="ml-1">CSV</span>
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

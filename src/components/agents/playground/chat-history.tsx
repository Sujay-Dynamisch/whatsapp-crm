'use client';

// The list of saved AI chats: open, search, rename, delete.
// Only titles are loaded here; a chat's messages load when it is opened.

import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Loader2, MessageSquare, Pencil, Search, SquarePen, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { ChatMode, ChatSummary } from '@/lib/ai/chats/types';
import { cn } from '@/lib/utils';

const DAY = 864e5;

export function groupLabel(iso: string, now = new Date()): string {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const t = Date.parse(iso);
  if (t >= start.getTime()) return 'Today';
  if (t >= start.getTime() - DAY) return 'Yesterday';
  if (t >= start.getTime() - 7 * DAY) return 'Last 7 days';
  if (t >= start.getTime() - 30 * DAY) return 'Last 30 days';
  return 'Older';
}

export function ChatHistory({
  mode,
  activeId,
  refresh,
  disabled,
  onOpen,
  onNew,
  onDeleted,
  onAvailable,
}: {
  mode: ChatMode;
  activeId: string | null;
  /** Changes when a chat was added or used: the list is read again. */
  refresh: number;
  disabled: boolean;
  onOpen: (id: string) => void;
  onNew: () => void;
  onDeleted: (id: string) => void;
  /** false: chats can't be saved yet (migration 123). */
  onAvailable: (ok: boolean) => void;
}) {
  const [chats, setChats] = useState<ChatSummary[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<{ id: string; title: string } | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  /** Only the latest request may fill the list. */
  const turn = useRef(0);

  useEffect(() => {
    const id = setTimeout(() => setSearch(query.trim()), 300);
    return () => clearTimeout(id);
  }, [query]);

  const load = useCallback(
    async (before?: string) => {
      const mine = ++turn.current;
      setBusy(true);
      try {
        const qs = new URLSearchParams({ mode });
        if (search) qs.set('q', search);
        if (before) qs.set('before', before);
        const res = await fetch(`/api/ai/chats?${qs}`);
        const d = await res.json().catch(() => ({}));
        if (mine !== turn.current) return;
        if (res.status === 404 && d.error === 'not_ready') return onAvailable(false);
        if (!res.ok) return setFailed(true);
        setFailed(false);
        setHasMore(!!d.hasMore);
        setChats((prev) => (before ? [...(prev ?? []), ...(d.chats as ChatSummary[]).filter((c) => !prev?.some((p) => p.id === c.id))] : d.chats));
      } catch {
        if (mine === turn.current) setFailed(true);
      } finally {
        if (mine === turn.current) setBusy(false);
      }
    },
    [mode, search, onAvailable],
  );
  useEffect(() => {
    void load();
  }, [load, refresh]);

  async function rename() {
    if (!editing) return;
    const title = editing.title.trim();
    const { id } = editing;
    setEditing(null);
    if (!title || title === chats?.find((c) => c.id === id)?.title) return;
    const res = await fetch(`/api/ai/chats/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title }) }).catch(() => null);
    if (!res?.ok) return void toast.error('Could not rename the chat');
    setChats((prev) => prev?.map((c) => (c.id === id ? { ...c, title } : c)) ?? null);
  }

  async function remove(id: string) {
    setAsking(null);
    const res = await fetch(`/api/ai/chats/${id}`, { method: 'DELETE' }).catch(() => null);
    if (!res?.ok && res?.status !== 404) return void toast.error('Could not delete the chat');
    setChats((prev) => prev?.filter((c) => c.id !== id) ?? null);
    onDeleted(id);
  }

  let last = '';
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="space-y-2 p-3">
        <Button variant="outline" size="sm" className="w-full justify-start" onClick={onNew} disabled={disabled}>
          <SquarePen className="mr-2 size-3.5" /> New chat
        </Button>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search chats…" aria-label="Search chats" className="h-8 pl-8 text-sm" />
        </div>
      </div>
      <nav aria-label="Your chats" className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {chats === null && !failed && (
          <p className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" /> Loading your chats…
          </p>
        )}
        {failed && (
          <p className="px-2 py-3 text-xs text-muted-foreground">
            Could not load your chats.{' '}
            <button type="button" className="font-medium text-primary underline-offset-2 hover:underline" onClick={() => void load()}>
              Try again
            </button>
          </p>
        )}
        {chats?.length === 0 && !failed && <p className="px-2 py-3 text-xs text-muted-foreground">{search ? 'No chat with this name.' : 'Your chats will show here.'}</p>}
        {chats?.map((c) => {
          const label = groupLabel(c.updated_at);
          const head = label !== last;
          last = label;
          return (
            <div key={c.id}>
              {head && <p className="px-2 pb-1 pt-3 text-[11px] font-medium text-muted-foreground">{label}</p>}
              {editing?.id === c.id ? (
                <form
                  className="flex items-center gap-1 px-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void rename();
                  }}
                >
                  <Input autoFocus value={editing.title} maxLength={100} onChange={(e) => setEditing({ id: c.id, title: e.target.value })} aria-label="Chat name" className="h-8 text-sm" />
                  <button type="submit" aria-label="Save name" className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground">
                    <Check className="size-3.5" />
                  </button>
                  <button type="button" onClick={() => setEditing(null)} aria-label="Keep the old name" className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground">
                    <X className="size-3.5" />
                  </button>
                </form>
              ) : asking === c.id ? (
                <div className="flex items-center justify-between gap-1 rounded-lg bg-rose-500/10 px-2 py-1.5 text-xs text-foreground">
                  <span>Delete for good?</span>
                  <span className="flex gap-1">
                    <button type="button" onClick={() => void remove(c.id)} className="rounded bg-rose-600 px-2 py-1 font-medium text-white hover:bg-rose-700">
                      Delete
                    </button>
                    <button type="button" onClick={() => setAsking(null)} className="rounded px-2 py-1 hover:bg-muted">
                      Keep
                    </button>
                  </span>
                </div>
              ) : (
                <div className={cn('group flex items-center rounded-lg', c.id === activeId ? 'bg-muted' : 'hover:bg-muted/60')}>
                  <button
                    type="button"
                    onClick={() => onOpen(c.id)}
                    disabled={disabled}
                    aria-current={c.id === activeId || undefined}
                    title={c.title}
                    className="flex min-w-0 flex-1 items-center gap-2 px-2 py-2 text-left text-sm text-foreground disabled:opacity-60"
                  >
                    <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="truncate">{c.title}</span>
                  </button>
                  <span className="flex shrink-0 pr-1 lg:opacity-0 lg:focus-within:opacity-100 lg:group-hover:opacity-100">
                    <button type="button" onClick={() => setEditing({ id: c.id, title: c.title })} aria-label={`Rename ${c.title}`} className="rounded p-1.5 text-muted-foreground hover:text-foreground">
                      <Pencil className="size-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setAsking(c.id)}
                      disabled={disabled && c.id === activeId}
                      aria-label={`Delete ${c.title}`}
                      className="rounded p-1.5 text-muted-foreground hover:text-rose-600"
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </span>
                </div>
              )}
            </div>
          );
        })}
        {hasMore && chats && (
          <Button variant="ghost" size="sm" className="mt-2 w-full text-xs" disabled={busy} onClick={() => void load(chats[chats.length - 1].updated_at)}>
            {busy && <Loader2 className="mr-1.5 size-3 animate-spin" />} Show more
          </Button>
        )}
      </nav>
      <p className="border-t border-border/70 px-3 py-2 text-[11px] text-muted-foreground">Only you can see your chats. They are deleted 1 year after you last use them.</p>
    </div>
  );
}

'use client';

// Agents → Playground: a ChatGPT-style chat with two modes.
//  • Assistant — ask about your CRM data (leads, callers, payments,
//    broadcasts) or anything else; answers come with number cards, tables
//    (CSV / PDF / maximize), follow-up chips, and a question card when the
//    request is unclear. POST /api/ai/assistant (admin+).
//  • Test my bot — chat as a customer; same replies the WhatsApp auto-reply
//    bot would send. POST /api/ai/playground.
// Files (image, PDF, text/CSV, voice) are turned into text by
// POST /api/ai/playground/upload and sent with the message.

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import {
  ArrowRight,
  ArrowUp,
  BarChart3,
  Bot,
  Check,
  Copy,
  FileText,
  HelpCircle,
  Image as ImageIcon,
  Loader2,
  Mic,
  Paperclip,
  Plus,
  RotateCcw,
  Square,
  UserCircle2,
  Users,
  Wallet,
  X,
} from 'lucide-react';

import { draftNote } from '@/lib/ai/assistant/app-note';
import type { MessageDraft } from '@/lib/ai/assistant/message-drafts';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Markdown } from '@/components/agents/playground/markdown';
import { SparkIcon } from '@/components/agents/spark-icon';
import { MessageDraftCard, type DraftResult } from '@/components/agents/playground/message-draft-card';
import { DataTableCard, type DataTable } from '@/components/agents/playground/data-table-card';

type Mode = 'assistant' | 'bot';

/** GET /api/ai/assistant: who is using the Playground (callers: own leads, daily limit). */
export interface PlaygroundAccessInfo {
  scope: 'admin' | 'caller' | 'member';
  limit: number | null;
  left: number | null;
}
type FileKind = 'image' | 'pdf' | 'text' | 'audio';

interface Attachment {
  id: string;
  name: string;
  kind: FileKind | null;
  text?: string;
  status: 'reading' | 'ready' | 'error';
  error?: string;
}

interface AssistantReply {
  text: string;
  ask: { question: string; options: string[] } | null;
  suggestions: string[];
  tables: DataTable[];
  stats: { label: string; value: string; hint?: string }[];
  notes: string[];
  /** WhatsApp messages waiting for a tap on Send. */
  drafts?: MessageDraft[];
}

interface Turn {
  id: string;
  role: 'user' | 'assistant';
  /** What the user sees. */
  content: string;
  /** What the AI gets (text + attached files as text). */
  payload: string;
  files?: { name: string; kind: FileKind | null }[];
  reply?: AssistantReply;
  /** What happened to each message card (by its place in reply.drafts). */
  draftResults?: Record<number, DraftResult>;
  handoff?: boolean;
}

const ACCEPT = 'image/*,application/pdf,.pdf,text/*,.csv,.txt,.md,.json,audio/*,.ogg,.opus,.mp3,.m4a,.wav,.webm';
const MAX_BYTES = 4 * 1024 * 1024;
const uid = () => Math.random().toString(36).slice(2, 10);

const CALLER_EXAMPLES: { icon: typeof Users; title: string; prompt: string }[] = [
  { icon: Users, title: 'Not called yet', prompt: "Show my leads I haven't called yet, newest first." },
  { icon: HelpCircle, title: "Didn't pick up", prompt: "Which of my leads didn't pick up 2 or more times?" },
  { icon: Wallet, title: 'My paid leads', prompt: 'List my leads who paid this month.' },
  { icon: BarChart3, title: 'My summary', prompt: 'Give me my summary for this month.' },
];

const EXAMPLES: Record<Mode, { icon: typeof Users; title: string; prompt: string }[]> = {
  assistant: [
    { icon: Users, title: 'Caller performance', prompt: 'How is each caller doing? Show open leads, not called yet and paid.' },
    { icon: Wallet, title: 'Paid this month', prompt: 'List the leads who paid this month with the amount.' },
    { icon: HelpCircle, title: "Didn't pick up", prompt: "Show leads who didn't pick up 3 or more times." },
    { icon: BarChart3, title: 'Quick summary', prompt: 'Give me a summary of this month: new leads, paid and revenue.' },
  ],
  bot: [
    { icon: Bot, title: 'Ask the fee', prompt: 'Hi, what is the fee for the course?' },
    { icon: Bot, title: 'Missed the session', prompt: "I couldn't attend the webinar yesterday, is there another one?" },
    { icon: Bot, title: 'Payment question', prompt: 'Can I pay in instalments?' },
    { icon: Bot, title: 'Talk to a person', prompt: 'I want to talk to someone from your team.' },
  ],
};

function filePayload(mode: Mode, a: Attachment): string {
  const text = (a.text ?? '').trim();
  if (mode === 'assistant') return `[Attached ${a.kind ?? 'file'}: ${a.name}]\n${text}`;
  // As the WhatsApp bot would see a customer's media.
  if (a.kind === 'audio') return text;
  if (a.kind === 'image') return `[Customer sent an image: ${text}]`;
  return `[Customer sent a document "${a.name}": ${text}]`;
}

/** What the AI sees of a turn: its text, plus what really happened to its message cards. */
function turnPayload(x: Turn): string {
  const notes = (x.reply?.drafts ?? []).map((d, i) => {
    const r = x.draftResults?.[i];
    const only = d.people.length === 1 ? d.people[0] : null;
    return draftNote(r?.who ?? (only ? [only.name, only.phone].filter(Boolean).join(' ') : d.to), r?.text ?? d.text, r?.state);
  });
  return [x.payload, ...notes].join('\n');
}

function FileIcon({ kind, className }: { kind: FileKind | null; className?: string }) {
  if (kind === 'image') return <ImageIcon className={className} />;
  if (kind === 'audio') return <Mic className={className} />;
  return <FileText className={className} />;
}

function Dots() {
  return (
    <span className="inline-flex items-center gap-1">
      {[0, 150, 300].map((d) => (
        <span key={d} className="size-1.5 animate-bounce rounded-full bg-muted-foreground/60" style={{ animationDelay: `${d}ms` }} />
      ))}
    </span>
  );
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
      className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      aria-label="Copy"
    >
      {done ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
    </button>
  );
}

export function AiPlayground({ onGoToSetup, access }: { onGoToSetup?: () => void; access?: PlaygroundAccessInfo | null }) {
  const t = useTranslations('Agents.playground');
  const isCaller = access?.scope === 'caller';
  // Members who are neither admins nor callers only test the bot (as before).
  const modes: Mode[] = access?.scope === 'member' ? ['bot'] : ['assistant', 'bot'];
  const [mode, setMode] = useState<Mode>(modes[0]);
  const [left, setLeft] = useState<number | null>(access?.left ?? null);
  useEffect(() => {
    setLeft(access?.left ?? null);
    if (access?.scope === 'member') setMode('bot');
  }, [access]);
  const outOfMessages = isCaller && left !== null && left <= 0;
  const [chats, setChats] = useState<Record<Mode, Turn[]>>({ assistant: [], bot: [] });
  const turns = chats[mode];
  const [input, setInput] = useState('');
  const [files, setFiles] = useState<Attachment[]>([]);
  const [sending, setSending] = useState(false);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [turns, sending]);

  // Grow the textarea with its content (up to ~8 lines).
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [input]);

  const setTurns = (fn: (prev: Turn[]) => Turn[]) => setChats((c) => ({ ...c, [mode]: fn(c[mode]) }));

  async function readFile(file: File): Promise<{ kind: FileKind; text: string }> {
    if (file.size > MAX_BYTES) throw new Error('Files can be up to 4 MB');
    const form = new FormData();
    form.append('file', file);
    const res = await fetch('/api/ai/playground/upload', { method: 'POST', body: form });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || 'Could not read the file');
    return { kind: d.kind as FileKind, text: String(d.text ?? '') };
  }

  const addFiles = (list: FileList | File[]) => {
    for (const file of Array.from(list).slice(0, 5)) {
      const id = uid();
      setFiles((f) => [...f, { id, name: file.name || 'file', kind: null, status: 'reading' }]);
      readFile(file)
        .then(({ kind, text }) => setFiles((f) => f.map((a) => (a.id === id ? { ...a, kind, text, status: 'ready' } : a))))
        .catch((e: Error) => {
          setFiles((f) => f.map((a) => (a.id === id ? { ...a, status: 'error', error: e.message } : a)));
          toast.error(e.message);
        });
    }
  };

  // Mic: record, transcribe, put the words in the box (like dictation).
  const toggleMic = async () => {
    if (recording) {
      recorderRef.current?.stop();
      return;
    }
    if (typeof window === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      toast.error('Voice recording is not supported in this browser');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      const parts: Blob[] = [];
      rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
      rec.onstop = async () => {
        stream.getTracks().forEach((tr) => tr.stop());
        setRecording(false);
        const type = rec.mimeType || 'audio/webm';
        const blob = new Blob(parts, { type });
        if (blob.size < 1000) return;
        setTranscribing(true);
        try {
          const { text } = await readFile(new File([blob], `voice.${type.includes('ogg') ? 'ogg' : type.includes('mp4') ? 'm4a' : 'webm'}`, { type }));
          setInput((v) => (v ? `${v} ${text}` : text));
          inputRef.current?.focus();
        } catch (e) {
          toast.error(e instanceof Error ? e.message : 'Could not understand the voice note');
        } finally {
          setTranscribing(false);
        }
      };
      recorderRef.current = rec;
      rec.start();
      setRecording(true);
    } catch {
      toast.error('Allow the microphone to record');
    }
  };

  const send = async (override?: string) => {
    const text = (override ?? input).trim();
    const ready = override ? [] : files.filter((f) => f.status === 'ready');
    if ((!text && !ready.length) || sending) return;
    if (outOfMessages) {
      toast.error(`You've used your ${access?.limit ?? 10} AI messages for today. They reset at midnight.`);
      return;
    }
    if (!override && files.some((f) => f.status === 'reading')) {
      toast.message('Still reading your file…');
      return;
    }

    const payload = [...ready.map((a) => filePayload(mode, a)), text].filter(Boolean).join('\n\n');
    const userTurn: Turn = { id: uid(), role: 'user', content: text, payload, files: ready.map((a) => ({ name: a.name, kind: a.kind })) };
    const history = [...turns, userTurn];
    const sendMode = mode;
    // By id, not by snapshot: a message card may be sent while the AI is thinking.
    const undo = () => setChats((c) => ({ ...c, [sendMode]: c[sendMode].filter((x) => x.id !== userTurn.id) }));
    setTurns((prev) => [...prev, userTurn]);
    if (!override) {
      setInput('');
      setFiles([]);
    }
    setSending(true);
    try {
      const res = await fetch(sendMode === 'assistant' ? '/api/ai/assistant' : '/api/ai/playground', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: history.map((x) => ({ role: x.role, content: turnPayload(x) })),
          tzOffset: new Date().getTimezoneOffset(),
        }),
      });
      const d = await res.json().catch(() => ({}));
      if (typeof d.left === 'number') setLeft(d.left);
      if (!res.ok) {
        toast.error(d.code === 'ai_not_configured' ? t('notConfigured') : d.error || t('noReply'));
        undo();
        if (!override) setInput(text);
        return;
      }
      const reply: Turn =
        sendMode === 'assistant'
          ? {
              id: uid(),
              role: 'assistant',
              content: (d as AssistantReply).text || '',
              // The AI sees its own words plus the question it asked.
              payload: [(d as AssistantReply).text, (d as AssistantReply).ask?.question].filter(Boolean).join('\n\n') || '(shown the data)',
              reply: d as AssistantReply,
            }
          : { id: uid(), role: 'assistant', content: d.reply || '', payload: d.reply || '…', handoff: Boolean(d.handoff) };
      setChats((c) => ({ ...c, [sendMode]: [...c[sendMode], reply] }));
    } catch {
      toast.error(t('unreachable'));
      undo();
      if (!override) setInput(text);
    } finally {
      setSending(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  };

  const lastAssistant = [...turns].reverse().find((x) => x.role === 'assistant');
  const canSend = (input.trim() || files.some((f) => f.status === 'ready')) && !sending && !outOfMessages && !files.some((f) => f.status === 'reading');
  const examples = mode === 'assistant' && isCaller ? CALLER_EXAMPLES : EXAMPLES[mode];

  const composer = (
    <div
      className={cn(
        'rounded-3xl border bg-background shadow-[0_2px_12px_-2px_rgba(0,0,0,0.08)] transition-colors focus-within:border-foreground/20',
        dragging ? 'border-primary bg-primary/5' : 'border-border',
      )}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
      }}
    >
      {outOfMessages && (
        <p className="mx-3 mt-3 rounded-xl bg-rose-500/10 px-3 py-2 text-xs text-rose-600">
          You&apos;ve used your {access?.limit ?? 10} AI messages for today. They reset at midnight.
        </p>
      )}
      {files.length > 0 && (
        <div className="flex flex-wrap gap-2 px-3 pt-3">
          {files.map((a) => (
            <span
              key={a.id}
              className={cn(
                'group inline-flex max-w-[220px] items-center gap-2 rounded-xl border px-2.5 py-1.5 text-xs',
                a.status === 'error' ? 'border-rose-300 bg-rose-50 text-rose-700 dark:bg-rose-950/30' : 'border-border bg-muted/50 text-foreground',
              )}
              title={a.error}
            >
              <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                {a.status === 'reading' ? <Loader2 className="size-3.5 animate-spin" /> : <FileIcon kind={a.kind} className="size-3.5" />}
              </span>
              <span className="min-w-0">
                <span className="block truncate font-medium">{a.name}</span>
                <span className="block text-[10px] text-muted-foreground">{a.status === 'reading' ? 'Reading…' : a.status === 'error' ? 'Could not read' : 'Ready'}</span>
              </span>
              <button type="button" onClick={() => setFiles((f) => f.filter((x) => x.id !== a.id))} className="rounded p-0.5 text-muted-foreground hover:text-foreground" aria-label="Remove file">
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <textarea
        ref={inputRef}
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={onKeyDown}
        onPaste={(e) => {
          const pasted = Array.from(e.clipboardData.files);
          if (pasted.length) {
            e.preventDefault();
            addFiles(pasted);
          }
        }}
        rows={1}
        placeholder={recording ? 'Listening… tap stop when done' : transcribing ? 'Turning your voice into text…' : mode === 'assistant' ? (isCaller ? 'Ask about your leads…' : 'Ask anything about your leads, callers, payments…') : t('placeholder')}
        className="block max-h-[200px] w-full resize-none bg-transparent px-4 pb-1 pt-3.5 text-sm text-foreground outline-none placeholder:text-muted-foreground"
      />
      <div className="flex items-center justify-between px-2.5 pb-2.5">
        <div className="flex items-center gap-1">
          <input
            ref={fileRef}
            type="file"
            multiple
            accept={ACCEPT}
            className="hidden"
            onChange={(e) => {
              if (e.target.files) addFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="flex size-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            aria-label="Attach a file"
            title="Attach image, PDF, CSV or voice note"
          >
            <Plus className="size-5" />
          </button>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void toggleMic()}
            disabled={transcribing}
            className={cn(
              'flex size-8 items-center justify-center rounded-full transition-colors',
              recording ? 'animate-pulse bg-rose-500 text-white' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
            aria-label={recording ? 'Stop recording' : 'Speak'}
          >
            {transcribing ? <Loader2 className="size-4 animate-spin" /> : recording ? <Square className="size-3.5 fill-current" /> : <Mic className="size-4" />}
          </button>
          <button
            type="button"
            onClick={() => void send()}
            disabled={!canSend}
            className="flex size-8 items-center justify-center rounded-full bg-foreground text-background transition-all hover:opacity-90 disabled:bg-muted disabled:text-muted-foreground"
            aria-label="Send"
          >
            {sending ? <Loader2 className="size-4 animate-spin" /> : <ArrowUp className="size-4" />}
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex h-[calc(100dvh-15rem)] min-h-[560px] flex-col overflow-hidden rounded-2xl border border-border bg-card">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-border/70 px-4 py-2.5">
        <div className="inline-flex rounded-full border border-border bg-muted/50 p-0.5">
          {(
            [
              ['assistant', 'Assistant', SparkIcon],
              ['bot', 'Test my bot', Bot],
            ] as [Mode, string, (p: { className?: string }) => React.ReactNode][]
          ).filter(([m]) => modes.includes(m)).map(([m, label, Icon]) => (
            <button
              key={m}
              type="button"
              disabled={sending}
              onClick={() => {
                setMode(m);
                setFiles([]);
              }}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-all',
                mode === m ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Icon className="size-3.5" /> {label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
        {isCaller && left !== null && (
          <span
            className={cn(
              'rounded-full px-2.5 py-1 text-xs font-medium',
              left <= 0 ? 'bg-rose-500/10 text-rose-600' : left <= 3 ? 'bg-amber-500/10 text-amber-600' : 'bg-primary/10 text-primary',
            )}
            title="AI messages left today (resets at midnight)"
          >
            {left} of {access?.limit ?? 10} left today
          </span>
        )}
        <Button variant="ghost" size="sm" onClick={() => setTurns(() => [])} disabled={turns.length === 0 || sending} className="text-muted-foreground">
          <RotateCcw className="mr-1.5 h-3.5 w-3.5" /> New chat
        </Button>
        </div>
      </div>

      {turns.length === 0 ? (
        // Empty state: greeting + centred composer + example cards.
        <div className="flex flex-1 flex-col items-center justify-center overflow-y-auto px-4 py-8">
          <div className="w-full max-w-2xl">
            <div className="mb-6 text-center">
              <span className="mx-auto mb-3 flex size-12 items-center justify-center rounded-2xl bg-[#D9785A]/10 ring-1 ring-[#D9785A]/20">
                {mode === 'assistant' ? <SparkIcon className="size-7" /> : <Bot className="size-6 text-primary" />}
              </span>
              <h2 className="text-2xl font-semibold tracking-tight text-foreground">{mode === 'assistant' ? 'What can I help with?' : 'Chat as a customer'}</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {mode !== 'assistant'
                  ? t('emptyDesc')
                  : isCaller
                    ? `Ask about your own leads and payments — or attach a file. ${access?.limit ?? 10} messages a day.`
                    : 'Ask about your leads, callers, payments and broadcasts — or attach a file.'}
              </p>
            </div>
            {composer}
            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              {examples.map((ex) => (
                <button
                  key={ex.title}
                  type="button"
                  onClick={() => void send(ex.prompt)}
                  disabled={outOfMessages}
                  className="group flex disabled:opacity-50 items-start gap-3 rounded-2xl border border-border bg-background p-3 text-left transition-all hover:border-primary/30 hover:bg-primary/5"
                >
                  <ex.icon className="mt-0.5 size-4 shrink-0 text-primary" />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-foreground">{ex.title}</span>
                    <span className="block truncate text-xs text-muted-foreground">{ex.prompt}</span>
                  </span>
                </button>
              ))}
            </div>
            {onGoToSetup && (
              <p className="mt-4 text-center">
                <Button variant="link" size="sm" onClick={onGoToSetup} className="h-auto p-0 text-xs text-muted-foreground">
                  {t('goToSetup')} <ArrowRight className="ml-1 h-3 w-3" />
                </Button>
              </p>
            )}
          </div>
        </div>
      ) : (
        <>
          <div ref={scrollRef} className="flex-1 overflow-y-auto">
            <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-6">
              {turns.map((turn) =>
                turn.role === 'user' ? (
                  <div key={turn.id} className="flex flex-col items-end gap-1.5">
                    {!!turn.files?.length && (
                      <div className="flex flex-wrap justify-end gap-1.5">
                        {turn.files.map((f, i) => (
                          <span key={i} className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-background px-2.5 py-1.5 text-xs text-foreground">
                            <FileIcon kind={f.kind} className="size-3.5 text-primary" /> {f.name}
                          </span>
                        ))}
                      </div>
                    )}
                    {turn.content && <div className="max-w-[85%] whitespace-pre-wrap rounded-3xl bg-muted px-4 py-2.5 text-sm text-foreground">{turn.content}</div>}
                  </div>
                ) : (
                  <div key={turn.id} className="flex gap-3">
                    <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center">
                      {mode === 'assistant' ? <SparkIcon className="size-6" /> : <Bot className="size-5 text-primary" />}
                    </span>
                    <div className="min-w-0 flex-1 space-y-3">
                      {turn.content && <Markdown text={turn.content} />}

                      {turn.reply && turn.reply.stats.length > 0 && (
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                          {turn.reply.stats.map((s) => (
                            <div key={s.label} className="rounded-xl border border-border bg-gradient-to-br from-background to-muted/40 p-3">
                              <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{s.label}</p>
                              <p className="mt-1 text-xl font-semibold text-foreground">{s.value}</p>
                              {s.hint && <p className="text-[11px] text-muted-foreground">{s.hint}</p>}
                            </div>
                          ))}
                        </div>
                      )}

                      {turn.reply?.tables.map((tb, i) => <DataTableCard key={i} table={tb} />)}

                      {turn.reply?.drafts?.map((d, i) => (
                        <MessageDraftCard
                          key={i}
                          draft={d}
                          result={turn.draftResults?.[i]}
                          onResult={(r) =>
                            setChats((c) => ({
                              ...c,
                              assistant: c.assistant.map((x) => {
                                if (x.id !== turn.id) return x;
                                const next = { ...x.draftResults };
                                if (r) next[i] = r;
                                else delete next[i];
                                return { ...x, draftResults: next };
                              }),
                            }))
                          }
                        />
                      ))}

                      {turn.reply?.notes.map((n, i) => (
                        <p key={i} className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300">
                          {n}
                        </p>
                      ))}

                      {turn.reply?.ask && (
                        <div className="rounded-2xl border border-primary/30 bg-primary/5 p-4">
                          <p className="flex items-start gap-2 text-sm font-medium text-foreground">
                            <HelpCircle className="mt-0.5 size-4 shrink-0 text-primary" /> {turn.reply.ask.question}
                          </p>
                          <div className="mt-3 flex flex-wrap gap-2">
                            {turn.reply.ask.options.map((o) => (
                              <button
                                key={o}
                                type="button"
                                disabled={sending || turn !== lastAssistant}
                                onClick={() => void send(o)}
                                className="rounded-full border border-primary/30 bg-background px-3 py-1.5 text-xs font-medium text-foreground transition-all hover:border-primary hover:bg-primary hover:text-primary-foreground disabled:opacity-50"
                              >
                                {o}
                              </button>
                            ))}
                            <button
                              type="button"
                              disabled={sending || turn !== lastAssistant}
                              onClick={() => inputRef.current?.focus()}
                              className="rounded-full px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
                            >
                              Something else…
                            </button>
                          </div>
                        </div>
                      )}

                      {turn.handoff && (
                        <p className="flex items-center gap-1.5 text-xs text-amber-600">
                          <UserCircle2 className="size-3.5" /> {t('handoff')}
                        </p>
                      )}

                      <div className="flex items-center gap-1">{turn.content && <CopyButton text={turn.content} />}</div>

                      {turn === lastAssistant && !sending && !!turn.reply?.suggestions.length && (
                        <div className="flex flex-wrap gap-2">
                          {turn.reply.suggestions.map((s) => (
                            <button
                              key={s}
                              type="button"
                              onClick={() => void send(s)}
                              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-3 py-1.5 text-xs text-foreground transition-all hover:border-primary/40 hover:bg-primary/5"
                            >
                              <SparkIcon className="size-3" /> {s}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ),
              )}

              {sending && (
                <div className="flex items-center gap-3">
                  <span className="flex size-7 shrink-0 items-center justify-center">
                    {mode === 'assistant' ? <SparkIcon className="size-6 animate-spin [animation-duration:3s]" /> : <Bot className="size-5 text-primary" />}
                  </span>
                  <span className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Dots /> {mode === 'assistant' ? 'Thinking and checking your data…' : t('thinking')}
                  </span>
                </div>
              )}
            </div>
          </div>
          <div className="mx-auto w-full max-w-3xl px-4 pb-4">
            {composer}
            <p className="mt-2 text-center text-[11px] text-muted-foreground">
              <Paperclip className="mr-1 inline size-3" />
              Images, PDFs, CSV / text files and voice notes · AI can make mistakes — check important numbers.
            </p>
          </div>
        </>
      )}
    </div>
  );
}

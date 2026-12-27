'use client';

// A WhatsApp message the Assistant prepared. Nothing goes out until the
// user taps Send here. "Sent" shows only after WhatsApp accepted it.

import { useRef, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, Check, LayoutTemplate, Loader2, MessageCircle, Send } from 'lucide-react';

import { TemplatePicker, type TemplateSendValues } from '@/components/inbox/template-picker';
import { Button, buttonVariants } from '@/components/ui/button';
import type { DraftState } from '@/lib/ai/assistant/app-note';
import { TEMPLATE_BODY_MAX, fillGeneralTemplate } from '@/lib/ai/assistant/general-template';
import type { DraftPerson, MessageDraft } from '@/lib/ai/assistant/message-drafts';
import { cn } from '@/lib/utils';
import type { MessageTemplate } from '@/types';

/** Kept in the chat (not in this card), so switching tabs can't bring back a used Send button. */
export interface DraftResult {
  state: DraftState;
  who?: string;
  text?: string;
  conversationId?: string;
}

const personName = (p: DraftPerson) => p.name || p.phone || 'Lead';

export function MessageDraftCard({
  draft,
  result,
  onResult,
  beforeSend,
  old = false,
}: {
  draft: MessageDraft;
  result?: DraftResult;
  onResult: (r: DraftResult | undefined) => void;
  /** Records in the saved chat that sending starts. false: could not, so don't send. */
  beforeSend?: (r: DraftResult) => Promise<boolean>;
  /** From a reopened chat: shown only, never sent from here again. */
  old?: boolean;
}) {
  const [picked, setPicked] = useState<string | null>(draft.people.length === 1 ? draft.people[0].contactId : null);
  const [text, setText] = useState(draft.text);
  const [error, setError] = useState<string | null>(null);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [templatesOpen, setTemplatesOpen] = useState(false);
  /** Locks at once: a fast double tap comes before the screen shows "Sending…". */
  const busy = useRef(false);

  const person = draft.people.find((p) => p.contactId === picked) ?? null;
  const canText = !!person && person.windowOpen && !closed.has(person.contactId);
  // Outside the 24-hour window the text goes inside the general template.
  const filled = person && !person.blocked && !canText && draft.template ? fillGeneralTemplate(draft.template, person.name, text) : null;
  const tooLong = !!filled && filled.preview.length > TEMPLATE_BODY_MAX;
  const sending = result?.state === 'sending';

  const post = async (p: DraftPerson, body: Record<string, unknown>, shownText: string) => {
    if (busy.current || result) return;
    busy.current = true;
    const who = p.phone && p.name ? `${p.name} (${p.phone})` : personName(p);
    setError(null);
    onResult({ state: 'sending', who, text: shownText });
    try {
      if (beforeSend && !(await beforeSend({ state: 'sending', who, text: shownText }))) {
        setError('Not sent: no connection. Try again.');
        onResult(undefined);
        return;
      }
      const res = await fetch('/api/whatsapp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contact_id: p.contactId, source: 'assistant', ...body }),
      });
      const d = await res.json().catch(() => null);
      if (res.ok && d?.success) {
        onResult({ state: 'sent', who, text: shownText, conversationId: d.conversation_id });
        return;
      }
      // A 500 can come after WhatsApp took the message, so don't call it "not sent".
      if (!d?.error || res.status === 500) {
        onResult({ state: 'unknown', who, text: shownText });
        return;
      }
      if (d.code === 'window_closed') setClosed((s) => new Set(s).add(p.contactId));
      else setError(`Not sent: ${d.error}`);
      onResult(undefined);
    } catch {
      onResult({ state: 'unknown', who, text: shownText });
    } finally {
      busy.current = false;
    }
  };

  const sendText = () => {
    const t = text.trim();
    if (person && canText && !person.blocked && t) void post(person, { message_type: 'text', content_text: t }, t);
  };

  const sendGeneral = () => {
    if (!person || !filled || !draft.template || tooLong || !text.trim()) return;
    void post(
      person,
      {
        message_type: 'template',
        template_name: draft.template.name,
        template_language: draft.template.language,
        template_message_params: { body: filled.params },
        template_params: filled.params,
      },
      filled.preview,
    );
  };

  const sendTemplate = (template: MessageTemplate, values: TemplateSendValues) => {
    setTemplatesOpen(false);
    if (!person || person.blocked) return;
    void post(
      person,
      {
        message_type: 'template',
        template_name: template.name,
        template_language: template.language,
        template_message_params: { body: values.body, headerText: values.headerText, buttonParams: values.buttonParams },
        template_params: values.body,
      },
      `Template "${template.name}"`,
    );
  };

  if (result && result.state !== 'sending') {
    const { state } = result;
    return (
      <div className="rounded-2xl border border-border bg-background p-4 text-sm">
        <p className="flex items-center gap-2 font-medium text-foreground">
          {state === 'sent' ? <Check className="size-4 text-emerald-600" /> : state === 'unknown' ? <AlertTriangle className="size-4 text-amber-600" /> : null}
          {state === 'sent' && `Sent to ${result.who}`}
          {state === 'unknown' && `Not sure if this reached ${result.who}`}
          {state === 'cancelled' && 'Cancelled. Nothing was sent.'}
        </p>
        {state === 'unknown' && <p className="mt-1 text-xs text-muted-foreground">Open the Inbox and check their chat before you send it again.</p>}
        {state !== 'cancelled' && <p className="mt-2 whitespace-pre-wrap break-words rounded-xl bg-muted px-3 py-2 text-foreground">{result.text}</p>}
        {state !== 'cancelled' && (
          <Link href={result.conversationId ? `/inbox?c=${result.conversationId}` : '/inbox'} className={cn(buttonVariants({ size: 'sm', variant: 'outline' }), 'mt-3')}>
            <MessageCircle className="mr-1.5 size-3.5" /> {result.conversationId ? 'Open chat' : 'Open Inbox'}
          </Link>
        )}
      </div>
    );
  }

  if (old) {
    return (
      <div className="rounded-2xl border border-border bg-background p-4 text-sm">
        <p className="font-medium text-foreground">Message for {draft.people.length === 1 ? personName(draft.people[0]) : draft.to}</p>
        <p className="mt-2 whitespace-pre-wrap break-words rounded-xl bg-muted px-3 py-2 text-foreground">{draft.text}</p>
        <p className="mt-2 text-xs text-muted-foreground">This is from an earlier chat and was not sent from here. To send it now, ask the Assistant again.</p>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-primary/30 bg-background p-4 text-sm">
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-2 font-medium text-foreground">
          <MessageCircle className="size-4 text-primary" /> WhatsApp message
        </p>
        <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">Not sent yet</span>
      </div>

      {draft.people.length > 1 && <p className="mt-3 text-xs font-medium text-foreground">Who should get it?</p>}
      <div className="mt-2 space-y-1.5" role={draft.people.length > 1 ? 'radiogroup' : undefined}>
        {draft.people.map((p) => {
          const details = [p.name ? p.phone : null, p.caller ? `Caller: ${p.caller}` : null].filter(Boolean).join(' · ');
          const body = (
            <>
              <span className="block font-medium text-foreground">{personName(p)}</span>
              {details && <span className="block text-xs text-muted-foreground">{details}</span>}
            </>
          );
          if (draft.people.length === 1) return <div key={p.contactId}>{body}</div>;
          return (
            <button
              key={p.contactId}
              type="button"
              role="radio"
              aria-checked={picked === p.contactId}
              disabled={sending}
              onClick={() => {
                setPicked(p.contactId);
                setError(null);
              }}
              className={cn('block w-full rounded-xl border px-3 py-2 text-left transition-colors', picked === p.contactId ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted')}
            >
              {body}
            </button>
          );
        })}
      </div>

      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        disabled={sending}
        maxLength={4096}
        rows={Math.min(10, Math.max(3, text.split('\n').length + 1))}
        aria-label="Message"
        className="mt-3 w-full resize-y rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm text-foreground outline-none focus:border-primary disabled:opacity-60"
      />

      {person?.blocked && <p className="mt-2 text-xs text-red-600 dark:text-red-400">{person.blocked}</p>}
      {filled && (
        <div className="mt-2">
          <p className="text-xs text-muted-foreground">
            They haven’t written in the last 24 hours, so this goes inside your approved template “{draft.template?.name}”. They will get:
          </p>
          <p className="mt-1.5 whitespace-pre-wrap break-words rounded-xl bg-muted px-3 py-2 text-foreground">{filled.preview}</p>
          {tooLong && <p className="mt-1.5 text-xs text-red-600 dark:text-red-400">Too long for a template. Shorten it by {filled.preview.length - TEMPLATE_BODY_MAX} characters.</p>}
        </div>
      )}
      {person && !person.blocked && !canText && !filled && (
        <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">
          They haven’t written in the last 24 hours, so WhatsApp allows only an approved template. The text above can’t be sent.
        </p>
      )}
      {error && <p className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</p>}

      <div className="mt-3 flex flex-wrap gap-2">
        {person && !person.blocked && !canText && !filled ? (
          <Button size="sm" disabled={sending} onClick={() => setTemplatesOpen(true)}>
            {sending ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <LayoutTemplate className="mr-1.5 size-3.5" />}
            {sending ? 'Sending…' : 'Choose a template'}
          </Button>
        ) : (
          <Button size="sm" disabled={sending || !person || !!person.blocked || !text.trim() || tooLong} onClick={filled ? sendGeneral : sendText}>
            {sending ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <Send className="mr-1.5 size-3.5" />}
            {sending ? 'Sending…' : 'Send'}
          </Button>
        )}
        {filled && (
          <Button size="sm" variant="outline" disabled={sending} onClick={() => setTemplatesOpen(true)}>
            Other template
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={sending} onClick={() => onResult({ state: 'cancelled', who: person ? personName(person) : draft.to })}>
          Cancel
        </Button>
      </div>

      {templatesOpen && <TemplatePicker open onOpenChange={setTemplatesOpen} onSelect={sendTemplate} />}
    </div>
  );
}

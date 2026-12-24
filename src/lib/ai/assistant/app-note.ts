// Lines the app (never the model) adds to the Assistant's chat history, so
// it knows what really happened to a message card. No imports: the chat
// screen uses this too.

/** Added once the user tapped Send and WhatsApp accepted the message. */
export const SENT_MARK = '(App note: SENT';

export type DraftState = 'sending' | 'sent' | 'unknown' | 'cancelled';

export function draftNote(who: string, text: string, state?: DraftState): string {
  if (state === 'sent') return `${SENT_MARK} by the user to ${who}: "${text}")`;
  if (state === 'cancelled') return `(App note: the user cancelled the message to ${who}. Not sent.)`;
  if (state === 'unknown') return `(App note: it is not known if the message to ${who} went out. The user should check the Inbox.)`;
  return `(App note: message card for ${who}, NOT sent yet: "${text}")`;
}

/** Strip app notes the model copies into its own answer. */
export const stripAppNotes = (text: string) => text.replace(/^\s*\(App note:.*$/gim, '').trim();

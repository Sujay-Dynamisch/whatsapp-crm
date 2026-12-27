// Shapes shared by the AI chat screen and the server. No server imports.
import type { DraftState } from '@/lib/ai/assistant/app-note';

export type ChatMode = 'assistant' | 'bot';

export interface ChatSummary {
  id: string;
  title: string;
  updated_at: string;
}

export interface SavedDraftResult {
  state: DraftState;
  who?: string;
  text?: string;
  conversationId?: string;
}

export interface SavedMessage {
  id: string;
  seq: number;
  role: 'user' | 'assistant';
  content: string;
  payload: string;
  files: { name: string; kind: string | null }[] | null;
  /** The Assistant's answer as sent to the screen; long tables carry `saved`. */
  reply: Record<string, unknown> | null;
  draft_results: Record<string, SavedDraftResult> | null;
  handoff: boolean;
  created_at: string;
}

/** Messages per request ("Show earlier messages" asks for the next). */
export const CHAT_PAGE = 30;
/** Rows of a table kept in the database; a longer one goes whole into a file. */
export const TABLE_ROWS_IN_DB = 100;
/** A question without an answer after this long did not get one (the API stops at 120 s). */
export const ANSWER_WAIT_MS = 130_000;

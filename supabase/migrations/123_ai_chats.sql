-- ============================================================
-- 123: AI Agent chat history (Agents → Playground).
--
--   ai_chats          one row per chat (owner, title, last use)
--   ai_chat_messages  questions and answers of the last 90 days
--   ai-chats bucket   private .json.gz files: tables over 100 rows, and
--                     chats unused for 90 days (deleted after 1 year)
--   ai_chat_trash     files left behind by deleted chats, for the clean-up
--
-- A chat belongs to one person: nobody else can read it, admins included.
-- Members only read; every write goes through the server (service role).
-- Archiving: src/lib/ai/chats/archive.ts (nightly, automations cron).
-- Idempotent — safe to re-run. The app works without it (chats are then
-- simply not saved).
-- ============================================================

CREATE TABLE IF NOT EXISTS public.ai_chats (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id   UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id      UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  mode         TEXT NOT NULL CHECK (mode IN ('assistant', 'bot')),
  title        TEXT NOT NULL DEFAULT 'New chat',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Set when the messages were moved to a file.
  archive_path TEXT
);
CREATE INDEX IF NOT EXISTS ai_chats_owner_idx ON public.ai_chats (user_id, account_id, mode, updated_at DESC);
CREATE INDEX IF NOT EXISTS ai_chats_updated_idx ON public.ai_chats (updated_at);
CREATE INDEX IF NOT EXISTS ai_chats_account_idx ON public.ai_chats (account_id);

CREATE TABLE IF NOT EXISTS public.ai_chat_messages (
  id            UUID PRIMARY KEY,
  seq           BIGINT GENERATED ALWAYS AS IDENTITY,
  chat_id       UUID NOT NULL REFERENCES public.ai_chats(id) ON DELETE CASCADE,
  role          TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  -- What the person sees, and what the AI gets (with the text of files).
  content       TEXT NOT NULL DEFAULT '',
  payload       TEXT NOT NULL DEFAULT '',
  files         JSONB,
  -- Number cards, tables (first 100 rows), question, message cards.
  reply         JSONB,
  draft_results JSONB,
  handoff       BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ai_chat_messages_chat_idx ON public.ai_chat_messages (chat_id, seq DESC);

CREATE TABLE IF NOT EXISTS public.ai_chat_trash (
  prefix     TEXT PRIMARY KEY,
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.ai_chats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_chat_trash ENABLE ROW LEVEL SECURITY; -- no policy: server only

DROP POLICY IF EXISTS ai_chats_select ON public.ai_chats;
CREATE POLICY ai_chats_select ON public.ai_chats FOR SELECT
  USING (user_id = (SELECT auth.uid()) AND account_id = (SELECT public.my_account_id()));

DROP POLICY IF EXISTS ai_chat_messages_select ON public.ai_chat_messages;
CREATE POLICY ai_chat_messages_select ON public.ai_chat_messages FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM public.ai_chats c
    WHERE c.id = chat_id AND c.user_id = (SELECT auth.uid()) AND c.account_id = (SELECT public.my_account_id())
  ));

REVOKE ALL ON public.ai_chats, public.ai_chat_messages, public.ai_chat_trash FROM anon, authenticated;
GRANT SELECT ON public.ai_chats, public.ai_chat_messages TO authenticated;
GRANT ALL ON public.ai_chats, public.ai_chat_messages, public.ai_chat_trash TO service_role;

-- However a chat goes (deleted, or its owner / account removed), its files go too.
CREATE OR REPLACE FUNCTION public.ai_chat_files_to_trash()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO ai_chat_trash (prefix) VALUES (OLD.account_id || '/' || OLD.id) ON CONFLICT DO NOTHING;
  RETURN OLD;
END;
$$;
ALTER FUNCTION public.ai_chat_files_to_trash() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.ai_chat_files_to_trash() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS ai_chat_files_to_trash ON public.ai_chats;
CREATE TRIGGER ai_chat_files_to_trash AFTER DELETE ON public.ai_chats
  FOR EACH ROW EXECUTE FUNCTION public.ai_chat_files_to_trash();

-- Private bucket: no storage policy, so only the server can open a file.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('ai-chats', 'ai-chats', FALSE, 20971520, ARRAY['application/gzip'])
ON CONFLICT (id) DO NOTHING;

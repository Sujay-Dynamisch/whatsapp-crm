-- ============================================================
-- 116: archive finished leads' chat history to compressed CSV.
--
-- A lead is "finished" when, for 60+ days, nothing has happened in their
-- chat and: no journey run is active/waiting, no callback request is open,
-- and they are not a customer (no `paid` / `customer` tag, no payment
-- record). Opted-out (STOP) and closed-lost leads qualify.
--
-- An admin runs the archive from Settings → Lead archive (preview first).
-- The app writes their contact details + every message into one
-- `.csv.gz` file in the private `lead-archives` bucket, records it in
-- lead_archives, and only then deletes exactly those messages. The contact,
-- its tags (incl. the STOP/unsubscribe tag) and the conversation row stay,
-- so "registered again → same caller", payments and the do-not-message
-- rule keep working; the chat shows that older history was archived.
-- Idempotent — safe to re-run.
-- ============================================================

SET search_path = public;

CREATE TABLE IF NOT EXISTS lead_archives (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  UUID        NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_by  UUID,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  file_path   TEXT        NOT NULL,
  bytes       BIGINT      NOT NULL DEFAULT 0,
  leads       INT         NOT NULL DEFAULT 0,
  messages    INT         NOT NULL DEFAULT 0,
  idle_days   INT         NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_lead_archives_account ON lead_archives (account_id, created_at DESC);

ALTER TABLE lead_archives ENABLE ROW LEVEL SECURITY;

-- Members see their account's archive list; files are only handed out by
-- the API (signed links, admins and unscoped members only). Writes go
-- through the service role.
DROP POLICY IF EXISTS lead_archives_select ON lead_archives;
CREATE POLICY lead_archives_select ON lead_archives FOR SELECT
  USING (account_id = (SELECT public.my_account_id()));

-- When a conversation's older history was moved to an archive file.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS history_archived_at TIMESTAMPTZ;

-- Private bucket (no public URLs; the API signs short-lived download links).
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('lead-archives', 'lead-archives', FALSE, 52428800, ARRAY['application/gzip'])
ON CONFLICT (id) DO NOTHING;

-- Finished leads of one account that still have messages, oldest first.
CREATE OR REPLACE FUNCTION public.lead_archive_candidates(p_account_id UUID, p_idle_days INT DEFAULT 60, p_limit INT DEFAULT 500)
RETURNS TABLE(contact_id UUID, conversation_id UUID)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT cv.contact_id, cv.id
  FROM conversations cv
  WHERE cv.account_id = p_account_id
    AND p_idle_days >= 30
    AND COALESCE(cv.last_message_at, cv.created_at) < NOW() - make_interval(days => p_idle_days)
    AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = cv.id)
    AND NOT EXISTS (SELECT 1 FROM journey_enrollments e WHERE e.contact_id = cv.contact_id AND e.status IN ('active', 'waiting'))
    AND NOT EXISTS (SELECT 1 FROM callback_requests r WHERE r.contact_id = cv.contact_id AND r.status <> 'done')
    AND NOT EXISTS (SELECT 1 FROM payment_records p WHERE p.contact_id = cv.contact_id)
    AND NOT EXISTS (
      SELECT 1 FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id
      WHERE ct.contact_id = cv.contact_id AND t.name IN ('paid', 'customer')
    )
  ORDER BY COALESCE(cv.last_message_at, cv.created_at), cv.id
  LIMIT GREATEST(1, LEAST(p_limit, 2000));
$$;

REVOKE ALL ON FUNCTION public.lead_archive_candidates(UUID, INT, INT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.lead_archive_candidates(UUID, INT, INT) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lead_archive_candidates(UUID, INT, INT) TO service_role;

-- ============================================================
-- 114: check the user's account once per query, not once per row.
--
-- On 18 Dec the Micro database fell over under load. The busiest
-- queries (the callback badge counts, the inbox list, and the Realtime
-- checks on every new message) used policies that call
-- is_account_member(account_id) / account_has_feature(account_id, …)
-- for EVERY row, each call looking up `profiles` again (~925k profile
-- scans in 20 minutes).
--
-- Each user belongs to exactly one account (profiles.user_id is unique),
-- so "member of this row's account" is the same as "row's account is my
-- account". my_account_id() returns that account once; wrapped in
-- (SELECT …) Postgres runs it once per query. Verified on live data for
-- all 19 users: same rows as before, 0 differences.
--
-- Also: an index for the open-callback counts, and `flow_runs` leaves
-- the Realtime publication (no screen listens to it).
-- Idempotent — safe to re-run. Write policies are unchanged.
-- ============================================================

SET search_path = public;

-- The signed-in user's account (NULL for none) — same rule as
-- is_account_member(…, 'viewer'): a profile with a role.
CREATE OR REPLACE FUNCTION public.my_account_id()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.account_id FROM profiles p
  WHERE p.user_id = auth.uid() AND p.account_role IS NOT NULL
$$;

REVOKE ALL ON FUNCTION public.my_account_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.my_account_id() FROM anon;
GRANT EXECUTE ON FUNCTION public.my_account_id() TO authenticated;

-- callback_requests (sidebar + header badges, dashboard, Callbacks page)
DROP POLICY IF EXISTS callback_requests_select ON callback_requests;
CREATE POLICY callback_requests_select ON callback_requests FOR SELECT
  USING (account_id = (SELECT public.my_account_id()));

DROP POLICY IF EXISTS feature_gate_select ON callback_requests;
CREATE POLICY feature_gate_select ON callback_requests AS RESTRICTIVE FOR SELECT TO authenticated
  USING ((SELECT public.account_has_feature((SELECT public.my_account_id()), 'callbacks')));

-- conversations (inbox list, unread totals, Realtime)
DROP POLICY IF EXISTS conversations_select ON conversations;
CREATE POLICY conversations_select ON conversations FOR SELECT
  USING (account_id = (SELECT public.my_account_id()));

-- messages (chat threads, Realtime on every new message)
DROP POLICY IF EXISTS messages_select ON messages;
CREATE POLICY messages_select ON messages FOR SELECT USING (
  EXISTS (
    SELECT 1 FROM conversations c
    WHERE c.id = messages.conversation_id
      AND c.account_id = (SELECT public.my_account_id())
  )
);

-- Open-callback counts: WHERE account_id = … AND status <> 'done' [AND priority = 'high'].
CREATE INDEX IF NOT EXISTS idx_callback_requests_account_open
  ON callback_requests (account_id, priority) WHERE status <> 'done';

-- No screen subscribes to flow_runs; stop decoding its changes for Realtime.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'flow_runs') THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.flow_runs;
  END IF;
END $$;

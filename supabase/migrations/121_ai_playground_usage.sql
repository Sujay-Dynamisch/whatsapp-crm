-- 121: daily AI Playground message count per member. Callers (086 scoped,
-- non-admin) may send 10 Playground messages a day (India day); admins are
-- not limited. Written only by the server (service role) through
-- use_ai_playground_message(), which counts and checks in one atomic step.

CREATE TABLE IF NOT EXISTS ai_playground_usage (
  account_id  uuid    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id     uuid    NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  day         date    NOT NULL,
  messages    integer NOT NULL DEFAULT 0 CHECK (messages >= 0),
  PRIMARY KEY (account_id, user_id, day)
);

ALTER TABLE ai_playground_usage ENABLE ROW LEVEL SECURITY;

-- A member sees their own count; admins see the account's.
DROP POLICY IF EXISTS ai_playground_usage_select ON ai_playground_usage;
CREATE POLICY ai_playground_usage_select ON ai_playground_usage FOR SELECT
  USING (user_id = auth.uid() OR is_account_member(account_id, 'admin'));

-- Use one message. Returns how many are left today, or -1 when the limit
-- was already reached (nothing counted).
CREATE OR REPLACE FUNCTION public.use_ai_playground_message(p_account uuid, p_user uuid, p_limit integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_day  date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_used integer;
BEGIN
  IF p_limit < 1 THEN
    RETURN -1;
  END IF;
  INSERT INTO ai_playground_usage (account_id, user_id, day, messages)
  VALUES (p_account, p_user, v_day, 1)
  ON CONFLICT (account_id, user_id, day)
    DO UPDATE SET messages = ai_playground_usage.messages + 1
    WHERE ai_playground_usage.messages < p_limit
  RETURNING messages INTO v_used;
  IF v_used IS NULL THEN
    RETURN -1;
  END IF;
  RETURN p_limit - v_used;
END;
$$;

-- Give a message back when the AI call failed (the member got no answer).
CREATE OR REPLACE FUNCTION public.give_back_ai_playground_message(p_account uuid, p_user uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE ai_playground_usage
     SET messages = GREATEST(messages - 1, 0)
   WHERE account_id = p_account
     AND user_id = p_user
     AND day = (now() AT TIME ZONE 'Asia/Kolkata')::date;
$$;

ALTER FUNCTION public.use_ai_playground_message(uuid, uuid, integer) OWNER TO postgres;
ALTER FUNCTION public.give_back_ai_playground_message(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.use_ai_playground_message(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.give_back_ai_playground_message(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.use_ai_playground_message(uuid, uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.give_back_ai_playground_message(uuid, uuid) TO service_role;

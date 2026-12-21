-- 120: last known status of each AI provider per account — the rate-limit
-- headers (Groq free tier: requests per DAY) and the last error, so the
-- AI Agents page can show which model is answering and how many free
-- replies are left today. Written by the server (service role) after
-- every AI call; admins can read their own account's rows.

CREATE TABLE IF NOT EXISTS ai_provider_status (
  account_id          uuid        NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  provider            text        NOT NULL,
  model               text        NOT NULL,
  limit_requests      integer,
  remaining_requests  integer,
  reset_requests_at   timestamptz,
  limit_tokens        integer,
  remaining_tokens    integer,
  last_ok_at          timestamptz,
  last_error_at       timestamptz,
  last_error          text,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, provider, model)
);

ALTER TABLE ai_provider_status ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_provider_status_select ON ai_provider_status;
CREATE POLICY ai_provider_status_select ON ai_provider_status FOR SELECT
  USING (is_account_member(account_id, 'admin'));

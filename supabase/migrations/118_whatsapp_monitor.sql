-- ============================================================
-- 118: WhatsApp token + Meta balance alerts.
--
-- Dec 2026: the access token expired unnoticed (every message failed for
-- a day), and Meta declines messages when the unpaid balance reaches its
-- limit because auto-pay is off. One row per account holds what the
-- monitor last found:
--
--   token_*  Meta's own answer (debug_token): valid? expires when?
--   bill_*   unpaid balance = bill_base (entered by an admin, 0 after
--            "Mark as paid") + what Meta charged since bill_since.
--            Off until an admin enters the balance.
--
-- Members read their own account's row; only the server writes.
-- Safe to re-run.
-- ============================================================

CREATE TABLE IF NOT EXISTS whatsapp_monitor (
  account_id          UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  token_state         TEXT NOT NULL DEFAULT 'unknown' CHECK (token_state IN ('unknown', 'ok', 'expiring', 'invalid')),
  token_never_expires BOOLEAN NOT NULL DEFAULT FALSE,
  token_expires_at    TIMESTAMPTZ,
  token_error         TEXT,
  token_checked_at    TIMESTAMPTZ,
  -- Last alert sent ('' = none), so each alert goes out once.
  token_notified      TEXT NOT NULL DEFAULT '',
  bill_enabled        BOOLEAN NOT NULL DEFAULT FALSE,
  bill_limit          NUMERIC(12,2) NOT NULL DEFAULT 2000 CHECK (bill_limit > 0),
  bill_base           NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (bill_base >= 0),
  bill_since          TIMESTAMPTZ,
  bill_spent          NUMERIC(12,2) NOT NULL DEFAULT 0,
  bill_currency       TEXT,
  bill_declined_at    TIMESTAMPTZ,
  bill_error          TEXT,
  bill_checked_at     TIMESTAMPTZ,
  bill_notified       TEXT NOT NULL DEFAULT '',
  bill_updated_by     UUID,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE whatsapp_monitor ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS whatsapp_monitor_select ON whatsapp_monitor;
CREATE POLICY whatsapp_monitor_select ON whatsapp_monitor FOR SELECT TO authenticated
  USING (account_id = (SELECT public.my_account_id()));

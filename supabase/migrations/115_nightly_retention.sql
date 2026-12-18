-- ============================================================
-- 115: nightly clean-up so the database stays small on Micro.
--
-- journey_events is the step-by-step run log (39% of the database).
-- Events older than 30 days are rolled up into journey_event_totals
-- (journey, step, event → count) and deleted, in one statement per
-- batch, so the canvas numbers (journey_stats) stay exactly the same.
-- Old runs lose their per-step history; every journey run ends within
-- 15 days, so only finished runs are affected.
--
-- notifications older than 60 days are deleted (the app only ever looks
-- back 7 days for de-duplication).
--
-- run_retention() runs every night at 03:00 IST (pg_cron), at most
-- 10 × 20,000 events per night. run_retention(p_dry_run => true) only
-- counts. Callable by the database owner / service role only.
-- Idempotent — safe to re-run.
-- ============================================================

SET search_path = public;

-- Rolled-up counts of deleted journey_events.
CREATE TABLE IF NOT EXISTS journey_event_totals (
  journey_id UUID   NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
  node_id    TEXT   NOT NULL,
  event      TEXT   NOT NULL,
  total      BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (journey_id, node_id, event)
);

ALTER TABLE journey_event_totals ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS journey_event_totals_select ON journey_event_totals;
CREATE POLICY journey_event_totals_select ON journey_event_totals FOR SELECT
  USING (EXISTS (SELECT 1 FROM journeys j WHERE j.id = journey_id AND j.account_id = (SELECT public.my_account_id())));

-- Cheap time-range lookups on append-only tables (BRIN: a few kB).
CREATE INDEX IF NOT EXISTS idx_journey_events_created_brin ON journey_events USING brin (created_at);
CREATE INDEX IF NOT EXISTS idx_notifications_created_brin ON notifications USING brin (created_at);

-- Canvas numbers: live events + rolled-up totals (same output as before).
CREATE OR REPLACE FUNCTION public.journey_stats(p_journey_id UUID)
RETURNS TABLE(node_id TEXT, event TEXT, total BIGINT)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT s.node_id, s.event, SUM(s.n)::BIGINT
  FROM (
    SELECT e.node_id, e.event, COUNT(*)::BIGINT AS n
    FROM journey_events e
    WHERE e.journey_id = p_journey_id
    GROUP BY e.node_id, e.event
    UNION ALL
    SELECT t.node_id, t.event, t.total
    FROM journey_event_totals t
    WHERE t.journey_id = p_journey_id
  ) s
  GROUP BY s.node_id, s.event;
$$;

GRANT EXECUTE ON FUNCTION public.journey_stats(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.run_retention(
  p_event_days        INT     DEFAULT 30,
  p_notification_days INT     DEFAULT 60,
  p_batch             INT     DEFAULT 20000,
  p_max_batches       INT     DEFAULT 10,
  p_dry_run           BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  ev_cutoff TIMESTAMPTZ := NOW() - make_interval(days => p_event_days);
  nt_cutoff TIMESTAMPTZ := NOW() - make_interval(days => p_notification_days);
  n         BIGINT;
  events    BIGINT := 0;
  notes     BIGINT := 0;
  batches   INT    := 0;
BEGIN
  -- Guard against a typo wiping recent history.
  IF p_event_days < 14 OR p_notification_days < 30 OR p_batch < 1 OR p_max_batches < 1 THEN
    RAISE EXCEPTION 'run_retention: refusing (events >= 14 days, notifications >= 30 days)';
  END IF;

  IF p_dry_run THEN
    RETURN jsonb_build_object(
      'dry_run', TRUE,
      'journey_events', (SELECT COUNT(*) FROM journey_events WHERE created_at < ev_cutoff),
      'notifications',  (SELECT COUNT(*) FROM notifications  WHERE created_at < nt_cutoff)
    );
  END IF;

  LOOP
    -- Delete a batch and add it to the totals in the same statement.
    WITH del AS (
      DELETE FROM journey_events
      WHERE id IN (
        SELECT id FROM journey_events
        WHERE created_at < ev_cutoff
        ORDER BY id
        LIMIT p_batch
      )
      RETURNING journey_id, node_id, event
    ),
    agg AS (
      SELECT journey_id, node_id, event, COUNT(*)::BIGINT AS c
      FROM del
      GROUP BY journey_id, node_id, event
    ),
    ins AS (
      INSERT INTO journey_event_totals AS t (journey_id, node_id, event, total)
      SELECT journey_id, node_id, event, c FROM agg
      ON CONFLICT (journey_id, node_id, event) DO UPDATE SET total = t.total + EXCLUDED.total
      RETURNING 1
    )
    SELECT COALESCE(SUM(c), 0) INTO n FROM agg;

    events  := events + n;
    batches := batches + 1;
    EXIT WHEN n < p_batch OR batches >= p_max_batches;
  END LOOP;

  DELETE FROM notifications WHERE created_at < nt_cutoff;
  GET DIAGNOSTICS notes = ROW_COUNT;

  RETURN jsonb_build_object('journey_events_rolled_up', events, 'notifications_deleted', notes, 'batches', batches);
END;
$$;

REVOKE ALL ON FUNCTION public.run_retention(INT, INT, INT, INT, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.run_retention(INT, INT, INT, INT, BOOLEAN) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_retention(INT, INT, INT, INT, BOOLEAN) TO service_role;

-- Every night at 03:00 IST (21:30 UTC). Re-running replaces the job.
CREATE EXTENSION IF NOT EXISTS pg_cron;
SELECT cron.schedule('nightly-retention', '30 21 * * *', $cron$SELECT public.run_retention()$cron$);

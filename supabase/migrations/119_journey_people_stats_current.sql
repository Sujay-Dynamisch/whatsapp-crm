-- ============================================================
-- 119: Journey card numbers follow where the person is NOW.
--
-- 106 counted anyone with an old completed run as "completed", so a lead
-- who re-entered the journey (or whose new run failed) was hidden there.
--   in_progress = has an active / waiting run
--   failed      = otherwise, their latest run failed
--   completed   = otherwise, has a completed run
-- Same signature and access as 106. Counts only: no data changes. Idempotent.
-- ============================================================

CREATE OR REPLACE FUNCTION public.journey_people_stats(p_journey_ids UUID[])
RETURNS TABLE (journey_id UUID, total BIGINT, in_progress BIGINT, completed BIGINT, failed BIGINT)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH per AS (
    SELECT e.journey_id,
           e.contact_id,
           bool_or(e.status = 'completed') AS done,
           bool_or(e.status IN ('active', 'waiting')) AS live,
           (array_agg(e.status ORDER BY e.entered_at DESC, e.id DESC))[1] = 'failed' AS bad
    FROM journey_enrollments e
    WHERE e.journey_id = ANY (p_journey_ids)
    GROUP BY e.journey_id, e.contact_id
  )
  SELECT per.journey_id,
         count(*),
         count(*) FILTER (WHERE live),
         count(*) FILTER (WHERE NOT live AND NOT bad AND done),
         count(*) FILTER (WHERE NOT live AND bad)
  FROM per
  GROUP BY per.journey_id;
$$;

REVOKE ALL ON FUNCTION public.journey_people_stats(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.journey_people_stats(UUID[]) TO authenticated, service_role;

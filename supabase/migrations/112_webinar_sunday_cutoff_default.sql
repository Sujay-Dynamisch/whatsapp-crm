-- ============================================================
-- 112: Sunday booking cut-off default 12 PM (180 min before the 3 PM
-- session), matching the app default (DEFAULT_WEBINAR_RULES) and the
-- journey's built-in fallback. Existing rows keep their saved value.
-- Idempotent — safe to re-run.
-- ============================================================
ALTER TABLE public.webinar_settings ALTER COLUMN weekend_cutoff_min SET DEFAULT 180;

-- ============================================================
-- 113: a paying customer is never "lost", and the "No answer" backlog.
--
-- 1. When a contact gets the `paid` or `customer` tag (ledger, one-click
--    Paid, conversion trigger 104, or by hand), their `closed_lost` tag is
--    removed. Before, a lead closed as lost by the nurture who later paid
--    kept both tags and was counted in both places. Backfilled.
-- 2. Journeys without automatic return now tell admins once when a
--    "No answer" request has waited 48h (journeyTick). Requests already
--    waiting longer than that are marked as told so the backlog doesn't
--    send a burst of notifications; they stay on the Callbacks page.
-- Idempotent — safe to re-run.
-- ============================================================

SET search_path = public;

CREATE OR REPLACE FUNCTION public.clear_lost_on_paid()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
BEGIN
  SELECT account_id INTO v_account FROM tags
  WHERE id = NEW.tag_id AND lower(name) IN ('paid', 'customer');
  IF v_account IS NULL THEN
    RETURN NEW;
  END IF;
  DELETE FROM contact_tags ct
  USING tags t
  WHERE ct.contact_id = NEW.contact_id
    AND ct.tag_id = t.id
    AND t.account_id = v_account
    AND lower(t.name) = 'closed_lost';
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'clear_lost_on_paid failed for contact %: %', NEW.contact_id, SQLERRM;
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.clear_lost_on_paid() OWNER TO postgres;

DROP TRIGGER IF EXISTS clear_lost_on_paid ON contact_tags;
CREATE TRIGGER clear_lost_on_paid
  AFTER INSERT ON contact_tags
  FOR EACH ROW EXECUTE FUNCTION public.clear_lost_on_paid();

-- Backfill: paid / customer contacts that still carry closed_lost.
DELETE FROM contact_tags ct
USING tags t
WHERE ct.tag_id = t.id
  AND lower(t.name) = 'closed_lost'
  AND EXISTS (
    SELECT 1 FROM contact_tags w JOIN tags wt ON wt.id = w.tag_id
    WHERE w.contact_id = ct.contact_id AND wt.account_id = t.account_id
      AND lower(wt.name) IN ('paid', 'customer')
  );

-- Backlog: "No answer" requests already past 48h count as told.
UPDATE callback_requests
SET reminded_at = NOW()
WHERE status = 'no_answer'
  AND reminded_at IS NULL
  AND handled_at <= NOW() - INTERVAL '48 hours';

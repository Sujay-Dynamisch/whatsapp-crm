-- ============================================================
-- 117: never archive a lead who has started paying.
--
-- 116 skipped leads with a payment record or a paid/customer tag. A
-- payment record (and the paid tag) is written only when the plan is
-- fully paid, so a lead with a payment plan, a part payment
-- (instalment) or a conversion but no full payment yet could still be
-- archived. Skip those too. Same signature and grants as 116.
-- ============================================================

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
    AND NOT EXISTS (SELECT 1 FROM payment_plans pp WHERE pp.contact_id = cv.contact_id)
    AND NOT EXISTS (SELECT 1 FROM payment_installments pi WHERE pi.contact_id = cv.contact_id)
    AND NOT EXISTS (SELECT 1 FROM conversions co WHERE co.contact_id = cv.contact_id)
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

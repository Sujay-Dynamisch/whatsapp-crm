-- ============================================================
-- 122: A payment change shows everywhere.
--
-- 104 turned a lead into a customer when a payment was added, but nothing
-- happened when one was removed, or when a lead without a caller got one:
--   * payment deleted / "Mark as not paid" / paid tag removed → the
--     conversion kept the old amount and the lead stayed a customer;
--   * a lead that paid before it had a caller stayed "No caller" in
--     Conversions and the caller reports.
-- Conversions an admin edited or added by hand are never touched.
-- Existing rows are corrected at the end. Idempotent — safe to re-run.
-- ============================================================

-- Bring one contact's conversion in line with the payments that are left.
CREATE OR REPLACE FUNCTION public.resync_conversion(p_contact UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_conv conversions%ROWTYPE;
  v_received NUMERIC(12, 2);
  v_record payment_records%ROWTYPE;
  v_paid_tag BOOLEAN;
BEGIN
  SELECT * INTO v_conv FROM conversions WHERE contact_id = p_contact;
  IF v_conv.id IS NULL OR v_conv.edited_at IS NOT NULL OR v_conv.source = 'manual' THEN
    RETURN;
  END IF;

  SELECT NULLIF(sum(amount), 0) INTO v_received FROM payment_installments WHERE contact_id = p_contact;
  SELECT * INTO v_record FROM payment_records WHERE contact_id = p_contact;
  SELECT EXISTS (
    SELECT 1
    FROM contact_tags ct
    JOIN tags t ON t.id = ct.tag_id
    JOIN payment_tracking pt ON pt.account_id = t.account_id AND lower(t.name) = lower(pt.paid_tag)
    WHERE ct.contact_id = p_contact
  ) INTO v_paid_tag;

  IF v_received IS NULL AND v_record.id IS NULL AND NOT v_paid_tag THEN
    -- No payment left: they are a lead again.
    DELETE FROM conversions WHERE id = v_conv.id;
    DELETE FROM contact_tags ct USING tags t
    WHERE ct.contact_id = p_contact AND t.id = ct.tag_id
      AND t.account_id = v_conv.account_id AND lower(t.name) = 'customer';
  ELSE
    UPDATE conversions
    SET amount = COALESCE(v_received, v_record.amount), updated_at = NOW()
    WHERE id = v_conv.id AND amount IS DISTINCT FROM COALESCE(v_received, v_record.amount);
  END IF;
END;
$$;
ALTER FUNCTION public.resync_conversion(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.resync_conversion(UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.resync_conversion_on_payment_delete()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.resync_conversion(OLD.contact_id);
  RETURN OLD;
EXCEPTION WHEN OTHERS THEN
  -- Never block removing a payment.
  RAISE WARNING 'resync_conversion failed for contact %: %', OLD.contact_id, SQLERRM;
  RETURN OLD;
END;
$$;
ALTER FUNCTION public.resync_conversion_on_payment_delete() OWNER TO postgres;

DROP TRIGGER IF EXISTS resync_conversion_on_installment_delete ON payment_installments;
CREATE TRIGGER resync_conversion_on_installment_delete
  AFTER DELETE ON payment_installments
  FOR EACH ROW EXECUTE FUNCTION public.resync_conversion_on_payment_delete();

DROP TRIGGER IF EXISTS resync_conversion_on_record_delete ON payment_records;
CREATE TRIGGER resync_conversion_on_record_delete
  AFTER DELETE ON payment_records
  FOR EACH ROW EXECUTE FUNCTION public.resync_conversion_on_payment_delete();

CREATE OR REPLACE FUNCTION public.resync_conversion_on_paid_tag_delete()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM tags t
    JOIN payment_tracking pt ON pt.account_id = t.account_id AND lower(t.name) = lower(pt.paid_tag)
    WHERE t.id = OLD.tag_id
  ) THEN
    PERFORM public.resync_conversion(OLD.contact_id);
  END IF;
  RETURN OLD;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'resync_conversion failed for contact %: %', OLD.contact_id, SQLERRM;
  RETURN OLD;
END;
$$;
ALTER FUNCTION public.resync_conversion_on_paid_tag_delete() OWNER TO postgres;
DROP TRIGGER IF EXISTS resync_conversion_on_paid_tag_delete ON contact_tags;
CREATE TRIGGER resync_conversion_on_paid_tag_delete
  AFTER DELETE ON contact_tags
  FOR EACH ROW EXECUTE FUNCTION public.resync_conversion_on_paid_tag_delete();

-- The first caller a paid lead gets owns the conversion. Later moves keep
-- the original caller (who made the sale), as before.
CREATE OR REPLACE FUNCTION public.conversion_gets_first_caller()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE conversions SET caller_id = NEW.assigned_caller_id, updated_at = NOW()
  WHERE contact_id = NEW.id AND caller_id IS NULL AND edited_at IS NULL;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'conversion_gets_first_caller failed for contact %: %', NEW.id, SQLERRM;
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.conversion_gets_first_caller() OWNER TO postgres;
DROP TRIGGER IF EXISTS conversion_gets_first_caller ON contacts;
CREATE TRIGGER conversion_gets_first_caller
  AFTER UPDATE OF assigned_caller_id ON contacts
  FOR EACH ROW
  WHEN (NEW.assigned_caller_id IS NOT NULL AND OLD.assigned_caller_id IS DISTINCT FROM NEW.assigned_caller_id)
  EXECUTE FUNCTION public.conversion_gets_first_caller();

-- Correct what is already out of step.
UPDATE conversions c SET caller_id = ct.assigned_caller_id, updated_at = NOW()
FROM contacts ct
WHERE ct.id = c.contact_id AND c.caller_id IS NULL AND c.edited_at IS NULL AND ct.assigned_caller_id IS NOT NULL;
SELECT public.resync_conversion(contact_id) FROM conversions;

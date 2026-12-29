-- divieight — Title commitment, inspection and appraisal before an offer.
-- Run this in the external Supabase SQL editor. Safe to run again.
-- Needs, already run: due-diligence-gate.sql, buyer-authorization.sql, title-escrow.sql.
--
-- 1. A title order can be opened before the offer, only for the title commitment. The closing later continues the SAME order (one order per property
--    is already enforced by title_escrow_orders.property_id being unique).
-- 2. The database itself refuses an authorization request, a member's response, and an authorization, while the title commitment, the inspection or the
--    appraisal has no current Required document. Requests already authorized are never touched.

ALTER TABLE public.title_escrow_orders ADD COLUMN IF NOT EXISTS preliminary_ordered_at timestamptz;
ALTER TABLE public.title_escrow_orders ADD COLUMN IF NOT EXISTS closing_sent_at timestamptz;
COMMENT ON COLUMN public.title_escrow_orders.preliminary_ordered_at IS 'Set when the order was opened before the offer, only for the title commitment.';
COMMENT ON COLUMN public.title_escrow_orders.closing_sent_at IS 'Set when a preliminary order was continued with the Closing Bundle, after acceptance.';

-- The categories that still have no current (not replaced) Required document.
CREATE OR REPLACE FUNCTION public.offer_documents_missing(_property uuid)
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(array_agg(c ORDER BY n), '{}')
  FROM unnest(ARRAY['title_commitment','inspection','appraisal']) WITH ORDINALITY AS need(c, n)
  WHERE NOT EXISTS (
    SELECT 1 FROM public.due_diligence_inventory d
    WHERE d.property_id = _property AND d.category = need.c AND d.required AND d.superseded_by IS NULL
  );
$$;
REVOKE ALL ON FUNCTION public.offer_documents_missing(uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.offer_documents_missing(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.enforce_offer_documents()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _property uuid;
  _missing text[];
BEGIN
  IF TG_TABLE_NAME = 'authorization_requests' THEN
    -- Other updates (deadline, reminders, a recommendation, a decline) are not affected.
    IF TG_OP = 'UPDATE' AND NOT (NEW.status = 'authorized' AND OLD.status IS DISTINCT FROM 'authorized') THEN
      RETURN NEW;
    END IF;
    _property := NEW.property_id;
  ELSE
    SELECT property_id INTO _property FROM public.authorization_requests WHERE id = NEW.request_id;
  END IF;
  _missing := public.offer_documents_missing(_property);
  IF cardinality(_missing) > 0 THEN
    RAISE EXCEPTION 'Not ready yet: waiting for %', replace(array_to_string(_missing, ', '), '_', ' ')
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.enforce_offer_documents() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS authorization_requests_offer_documents ON public.authorization_requests;
CREATE TRIGGER authorization_requests_offer_documents
  BEFORE INSERT OR UPDATE OF status ON public.authorization_requests
  FOR EACH ROW EXECUTE FUNCTION public.enforce_offer_documents();

DROP TRIGGER IF EXISTS authorization_responses_offer_documents ON public.authorization_responses;
CREATE TRIGGER authorization_responses_offer_documents
  BEFORE INSERT OR UPDATE ON public.authorization_responses
  FOR EACH ROW EXECUTE FUNCTION public.enforce_offer_documents();

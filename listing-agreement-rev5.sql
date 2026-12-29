-- Client change A9: the seller signs divieight's Listing Agreement (Revision 5), and nothing else, before a listing is sent for approval.
-- Run in the Supabase SQL editor AFTER listing-two-approvals.sql, reservation-guard.sql, protect-buyer-status.sql and document-access.sql. Safe to run again.
--
--   1. A signature also keeps the device and what the seller confirmed. Only the server writes it, and it is never changed afterwards.
--   2. A new listing can't be sent for approval, or published, without a Revision 5 signature for that home. Listings that are already live keep the version
--      they were published with.
--   3. listing_election_changes: a change of exit type or kept shares after signing. The Listing Agent confirms it (Section 6.4). Not after the first
--      reservation (Terms Freeze).
--
-- Nothing that was signed is changed or deleted. Sellers whose listing is waiting for approval now are asked to sign Revision 5; their approvals stay.

-- ---------------------------------------------------------------------------------------------------------
-- 1. The signature
-- ---------------------------------------------------------------------------------------------------------
ALTER TABLE public.signed_documents
  ADD COLUMN IF NOT EXISTS user_agent text,
  ADD COLUMN IF NOT EXISTS details jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS signed_documents_listing_agreement_once ON public.signed_documents (property_id, document_version, (details->>'property'))
  WHERE document_type = 'listing_agreement' AND details IS NOT NULL;

DROP POLICY IF EXISTS "Sellers can create their own signed documents" ON public.signed_documents;

CREATE OR REPLACE FUNCTION public.listing_agreement_record()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.document_type = 'listing_agreement' AND auth.role() IN ('authenticated', 'anon') THEN
      RAISE EXCEPTION 'The Listing Agreement is signed on its own page.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  -- Only the database itself, when a property or an account is removed, clears or removes the row.
  IF OLD.document_type = 'listing_agreement' AND pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'A signed Listing Agreement is never changed or deleted.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
DROP TRIGGER IF EXISTS listing_agreement_record ON public.signed_documents;
CREATE TRIGGER listing_agreement_record BEFORE INSERT OR UPDATE OR DELETE ON public.signed_documents FOR EACH ROW EXECUTE FUNCTION public.listing_agreement_record();

-- ---------------------------------------------------------------------------------------------------------
-- 2. No approval and no publication without it
-- ---------------------------------------------------------------------------------------------------------
-- The same line as in the signed text (propertyLine() in src/lib/listing-agreement.ts).
CREATE OR REPLACE FUNCTION public.listing_agreement_signed(_property_id uuid, _address text, _city text, _state text, _zip text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.signed_documents d WHERE d.property_id = _property_id AND d.document_type = 'listing_agreement' AND d.document_version = 'Revision 5'
    AND d.details->>'property' = COALESCE(_address, '') || ', ' || COALESCE(_city, '') || ', ' || COALESCE(_state, '') || ' ' || COALESCE(_zip, ''));
$$;

CREATE OR REPLACE FUNCTION public.listing_versions_need_agreement()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.kind = 'new' AND NOT public.listing_agreement_signed(NEW.property_id, NEW.facts->>'address', NEW.facts->>'city', NEW.facts->>'state', NEW.facts->>'zip') THEN
    RAISE EXCEPTION 'Sign the Listing Agreement first. The listing is sent for approval after that.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS listing_versions_need_agreement ON public.listing_versions;
CREATE TRIGGER listing_versions_need_agreement BEFORE INSERT ON public.listing_versions FOR EACH ROW EXECUTE FUNCTION public.listing_versions_need_agreement();

CREATE OR REPLACE FUNCTION public.properties_listing_agreement()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status::text = 'listed' AND (TG_OP = 'INSERT' OR OLD.status::text IS DISTINCT FROM 'listed')
     AND NOT public.listing_agreement_signed(NEW.id, NEW.address, NEW.city, NEW.state, NEW.zip) THEN
    RAISE EXCEPTION 'Sign the Listing Agreement first. A listing without the seller''s signature is not published.' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.exit_type::text, COALESCE(NEW.retained_shares, 0)) IS DISTINCT FROM (OLD.exit_type::text, COALESCE(OLD.retained_shares, 0))
     AND COALESCE(current_setting('divieight.listing_election', true), '') <> NEW.id::text
     AND EXISTS (SELECT 1 FROM public.signed_documents d WHERE d.property_id = OLD.id AND d.document_type = 'listing_agreement') THEN
    RAISE EXCEPTION 'The Listing Agreement is signed. The exit type and the kept shares change only when the Listing Agent confirms it.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS properties_listing_agreement ON public.properties;
CREATE TRIGGER properties_listing_agreement BEFORE INSERT OR UPDATE ON public.properties FOR EACH ROW EXECUTE FUNCTION public.properties_listing_agreement();

-- ---------------------------------------------------------------------------------------------------------
-- 3. Changing the exit type or the kept shares after signing
-- ---------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.listing_election_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  from_exit_type text NOT NULL,
  from_retained_shares integer NOT NULL,
  to_exit_type text NOT NULL CHECK (to_exit_type IN ('full_exit', 'hybrid_exit')),
  to_retained_shares integer NOT NULL CHECK ((to_exit_type = 'full_exit' AND to_retained_shares = 0) OR (to_exit_type = 'hybrid_exit' AND to_retained_shares BETWEEN 1 AND 2)),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'declined', 'withdrawn')),
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid,
  decided_agent_id uuid,
  decided_at timestamptz,
  decline_reason text
);
CREATE INDEX IF NOT EXISTS listing_election_changes_property_idx ON public.listing_election_changes (property_id, requested_at);
CREATE UNIQUE INDEX IF NOT EXISTS listing_election_changes_one_pending ON public.listing_election_changes (property_id) WHERE status = 'pending';
ALTER TABLE public.listing_election_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.listing_election_changes FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.listing_election_changes TO service_role;
-- Read and written through the server only. No policy: a browser has no direct access.
DO $$ BEGIN
  IF to_regprocedure('public.audit_row_change()') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS audit_row_change_listing_election_changes ON public.listing_election_changes;
    CREATE TRIGGER audit_row_change_listing_election_changes AFTER INSERT OR UPDATE OR DELETE ON public.listing_election_changes
      FOR EACH ROW EXECUTE FUNCTION public.audit_row_change('false', 'id', 'status,property_id');
  END IF;
END $$;

-- The rules both steps check. The property row is locked by the caller, so a reservation can't arrive in between.
CREATE OR REPLACE FUNCTION public.check_listing_election(_p public.properties, _exit_type text, _retained integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF _p.hard_locked IS TRUE OR _p.listing_status::text <> 'forming' OR EXISTS (SELECT 1 FROM public.pod_reservations r WHERE r.property_id = _p.id) THEN
    RAISE EXCEPTION 'A buyer has reserved a share, so the exit type and the kept shares can no longer be changed.' USING ERRCODE = 'check_violation';
  END IF;
  IF _p.listing_agent_id IS NULL OR _p.listing_agent_engagement_status IS DISTINCT FROM 'accepted' THEN
    RAISE EXCEPTION 'Your Listing Agent has to accept the engagement first: they confirm this change.' USING ERRCODE = 'check_violation';
  END IF;
  -- A second kept share carries one enrollment fee. Each paid fee covers one home.
  IF _exit_type = 'hybrid_exit' AND _retained = 2 AND public.kept_shares(_p.exit_type::text, _p.retained_shares::integer) < 2
     AND (SELECT count(*) FROM public.enrollment_payments e WHERE e.seller_id = _p.seller_id AND e.status = 'paid')
       <= (SELECT count(*) FROM public.properties o WHERE o.seller_id = _p.seller_id AND o.id <> _p.id AND public.kept_shares(o.exit_type::text, o.retained_shares::integer) >= 2) THEN
    RAISE EXCEPTION 'Keeping a second share needs the Platform Enrollment Fee, and none is on file for this home. Contact divieight before you ask for this change.' USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.request_listing_election(_property_id uuid, _actor uuid, _exit_type text, _retained integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _p public.properties%ROWTYPE;
  _kept integer := CASE WHEN _exit_type = 'hybrid_exit' THEN _retained ELSE 0 END;
  _id uuid;
BEGIN
  SELECT * INTO _p FROM public.properties WHERE id = _property_id FOR UPDATE;
  IF NOT FOUND OR _p.seller_id IS DISTINCT FROM _actor THEN RAISE EXCEPTION 'Property not found.'; END IF;
  IF _exit_type IS NULL OR _exit_type NOT IN ('full_exit', 'hybrid_exit') OR (_exit_type = 'hybrid_exit' AND COALESCE(_kept, 0) NOT BETWEEN 1 AND 2) THEN
    RAISE EXCEPTION 'Choose Full Exit, or Hybrid Exit with one or two shares.' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.signed_documents d WHERE d.property_id = _p.id AND d.document_type = 'listing_agreement') THEN
    RAISE EXCEPTION 'Sign the Listing Agreement first.' USING ERRCODE = 'check_violation';
  END IF;
  IF COALESCE(_p.exit_type::text, 'full_exit') = _exit_type AND public.kept_shares(_p.exit_type::text, _p.retained_shares::integer) = _kept THEN
    RAISE EXCEPTION 'That is already your choice.' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM public.check_listing_election(_p, _exit_type, _kept);
  UPDATE public.listing_election_changes SET status = 'withdrawn', decided_at = now(), decided_by = _actor WHERE property_id = _p.id AND status = 'pending';
  INSERT INTO public.listing_election_changes (property_id, from_exit_type, from_retained_shares, to_exit_type, to_retained_shares, requested_by)
    VALUES (_p.id, COALESCE(_p.exit_type::text, 'full_exit'), public.kept_shares(_p.exit_type::text, _p.retained_shares::integer), _exit_type, _kept, _actor) RETURNING id INTO _id;
  RETURN jsonb_build_object('id', _id);
END;
$$;

CREATE OR REPLACE FUNCTION public.decide_listing_election(_change_id uuid, _actor uuid, _confirm boolean, _reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _c public.listing_election_changes%ROWTYPE;
  _p public.properties%ROWTYPE;
  _agent uuid;
BEGIN
  SELECT * INTO _c FROM public.listing_election_changes WHERE id = _change_id;
  SELECT * INTO _p FROM public.properties WHERE id = _c.property_id FOR UPDATE;
  SELECT * INTO _c FROM public.listing_election_changes WHERE id = _change_id FOR UPDATE;
  SELECT a.id INTO _agent FROM public.agents a WHERE a.auth_user_id = _actor AND a.id = _p.listing_agent_id AND _p.listing_agent_engagement_status = 'accepted';
  IF _c.id IS NULL OR _agent IS NULL THEN RAISE EXCEPTION 'Only the Listing Agent of this home confirms this change.' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF _c.status <> 'pending' THEN RAISE EXCEPTION 'This change is no longer waiting for you.' USING ERRCODE = 'check_violation'; END IF;
  IF _confirm IS TRUE THEN
    PERFORM public.check_listing_election(_p, _c.to_exit_type, _c.to_retained_shares);
    PERFORM set_config('divieight.listing_election', _p.id::text, true);
    PERFORM set_config('divieight.listing_write', 'internal', true);
    UPDATE public.properties SET exit_type = _c.to_exit_type, retained_shares = _c.to_retained_shares WHERE id = _p.id RETURNING * INTO _p;
    PERFORM set_config('divieight.listing_write', '', true);
    PERFORM set_config('divieight.listing_election', '', true);
    -- What is waiting for approval shows the confirmed choice. The approvals already given stay: the Listing Agent has just confirmed this one.
    UPDATE public.listing_versions SET facts = facts || jsonb_build_object('exit_type', _p.exit_type, 'retained_shares', _p.retained_shares)
      WHERE property_id = _p.id AND status IN ('agent_review', 'admin_review', 'approved');
    UPDATE public.listing_content_items i SET original_content = public.listing_facts_text(v.facts)
      FROM public.listing_versions v WHERE v.id = i.version_id AND v.property_id = _p.id AND v.status = 'agent_review' AND i.item_type = 'facts' AND i.disposition = 'pending';
  END IF;
  UPDATE public.listing_election_changes SET status = CASE WHEN _confirm IS TRUE THEN 'confirmed' ELSE 'declined' END, decided_by = _actor, decided_agent_id = _agent, decided_at = now(), decline_reason = _reason WHERE id = _c.id;
  RETURN jsonb_build_object('property_id', _p.id, 'seller_id', _p.seller_id, 'address', _p.address, 'from_exit_type', _c.from_exit_type, 'from_retained_shares', _c.from_retained_shares,
    'to_exit_type', _c.to_exit_type, 'to_retained_shares', _c.to_retained_shares);
END;
$$;

REVOKE ALL ON FUNCTION public.listing_agreement_signed(uuid, text, text, text, text), public.check_listing_election(public.properties, text, integer),
  public.request_listing_election(uuid, uuid, text, integer), public.decide_listing_election(uuid, uuid, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_listing_election(uuid, uuid, text, integer), public.decide_listing_election(uuid, uuid, boolean, text) TO service_role;

-- ---------------------------------------------------------------------------------------------------------
-- 4. Listings that are waiting now
-- ---------------------------------------------------------------------------------------------------------
INSERT INTO public.notifications (seller_id, message, type)
  SELECT p.seller_id, 'Please sign the Listing Agreement (Revision 5) for ' || p.address || '. Open My Listings and choose Listing Agreement. Your listing can be published after that.', 'listing'
    FROM public.properties p
   WHERE EXISTS (SELECT 1 FROM public.listing_versions v WHERE v.property_id = p.id AND v.status IN ('agent_review', 'admin_review', 'approved') AND v.kind = 'new')
     AND NOT public.listing_agreement_signed(p.id, p.address, p.city, p.state, p.zip)
     AND NOT EXISTS (SELECT 1 FROM public.notifications n WHERE n.seller_id = p.seller_id AND n.message LIKE 'Please sign the Listing Agreement (Revision 5) for ' || p.address || '.%');

NOTIFY pgrst, 'reload schema';

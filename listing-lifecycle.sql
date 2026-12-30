-- Client change C4: Terms Freeze, the listing period, and how a listing ends (Listing Agreement Revision 5, sections 2, 6.4, 8, 9, 10 and 11).
-- Run in the Supabase SQL editor AFTER hybrid-seller-vetting.sql. Safe to run again.
--
--   1. At Terms Freeze the price, the exit type and the kept shares are fixed, whoever writes.
--   2. A listing is active for 180 days from publication, and longer when buyers have joined. The seller can extend it before Terms Freeze.
--   3. A listing ends by withdrawal, by the end of its period, or by a sale outside the platform. The shares are released and it never comes back:
--      the seller lists the home again as a new listing.
--   4. Listings that are live today get their 180 days from their publication date. One that would end at once is NOT ended: the admin decides (last query).
--
-- Names. The Listing Agreement says "Terms Freeze" for the first reservation and "Hard-Lock" for a full Buyer Group. The database has older names:
--   properties.hard_locked, hard_locked_at  = Terms Freeze (the first share is reserved)
--   properties.listing_status 'system_lock' = Hard-Lock (all eight shares are committed)
--
-- Nothing signed, paid or logged is changed or deleted.

COMMENT ON COLUMN public.properties.hard_locked IS 'Terms Freeze in the Listing Agreement: the first share is reserved, so the price and terms are fixed. NOT the "Hard-Lock" of the agreement (that is listing_status = system_lock).';
COMMENT ON COLUMN public.properties.hard_locked_at IS 'When Terms Freeze happened: the first share was reserved.';
COMMENT ON COLUMN public.properties.listing_status IS 'forming; system_lock = "Hard-Lock" in the Listing Agreement, all eight shares are committed; closing_ready; active = closed, co-owned.';

-- ---------------------------------------------------------------------------------------------------------
-- 1. What the rules look at
-- ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.listing_is_over(_status text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT COALESCE(_status, '') IN ('withdrawn', 'expired', 'ended', 'cancelled'); $$;

-- The moment the first share was reserved, or null. It never goes away, also when that buyer leaves.
CREATE OR REPLACE FUNCTION public.terms_freeze_at(_property_id uuid)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(p.hard_locked_at, (SELECT min(r.reserved_at) FROM public.pod_reservations r WHERE r.property_id = p.id), CASE WHEN p.hard_locked THEN p.created_at END)
    FROM public.properties p WHERE p.id = _property_id;
$$;

-- Shares reserved by buyers plus shares the seller keeps.
CREATE OR REPLACE FUNCTION public.committed_shares(_property_id uuid)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT (public.kept_shares(p.exit_type::text, p.retained_shares::integer)
        + COALESCE((SELECT sum(r.shares_reserved) FROM public.pod_reservations r WHERE r.property_id = p.id AND r.status = 'reserved'), 0))::integer
    FROM public.properties p WHERE p.id = _property_id;
$$;

-- An offer has been presented: every member authorized the tender of an offer, or the home is already past that point.
CREATE OR REPLACE FUNCTION public.offer_presented(_property_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.properties p WHERE p.id = _property_id AND p.listing_status::text IN ('closing_ready', 'active'))
      OR EXISTS (SELECT 1 FROM public.authorization_requests a WHERE a.property_id = _property_id AND a.status = 'authorized'
                   AND a.action_type IN ('offer_tender', 'offer_revision', 'counter_offer_acceptance', 'final_repa_acceptance'));
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 2. The listing period of each published home
-- ---------------------------------------------------------------------------------------------------------
-- A table of its own, because everybody can read a live row of properties, and a withdrawal notice is not public.
CREATE TABLE IF NOT EXISTS public.listing_periods (
  property_id uuid PRIMARY KEY REFERENCES public.properties(id) ON DELETE CASCADE,
  published_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  -- A listing from before this file whose time was already over: the admin decides, no job ends it.
  admin_decides boolean NOT NULL DEFAULT false,
  notice_at timestamptz,
  notice_effective_at timestamptz,
  -- The group reached four shares, so the notice has no effect. told_at is set when the seller has been told.
  notice_void_at timestamptz,
  notice_void_told_at timestamptz,
  ended_at timestamptz,
  end_reason text CHECK (end_reason IN ('withdrawn', 'period_ended', 'sold_elsewhere', 'no_closing')),
  ended_by uuid,
  outside_contract_on date,
  -- The buyers who had a share or a rank here, and when they were told. Empty: the hourly job tells them.
  ended_buyers uuid[] NOT NULL DEFAULT '{}',
  end_told_at timestamptz,
  CHECK ((ended_at IS NULL) = (end_reason IS NULL))
);
ALTER TABLE public.listing_periods ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.listing_periods FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.listing_periods TO service_role;
-- Read and written through the server only. No policy: a browser has no direct access.
DO $$ BEGIN
  IF to_regprocedure('public.audit_row_change()') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS audit_row_change_listing_periods ON public.listing_periods;
    CREATE TRIGGER audit_row_change_listing_periods AFTER INSERT OR UPDATE OR DELETE ON public.listing_periods
      FOR EACH ROW EXECUTE FUNCTION public.audit_row_change('false', 'property_id', 'ends_at,notice_effective_at,end_reason');
  END IF;
END $$;

-- 180 days from publication.
CREATE OR REPLACE FUNCTION public.start_listing_period()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _from timestamptz := COALESCE(NEW.published_at, now());
BEGIN
  IF NEW.status::text = 'listed' AND (TG_OP = 'INSERT' OR OLD.status::text IS DISTINCT FROM 'listed') THEN
    INSERT INTO public.listing_periods (property_id, published_at, ends_at) VALUES (NEW.id, _from, _from + interval '180 days')
      ON CONFLICT (property_id) DO UPDATE SET published_at = EXCLUDED.published_at, ends_at = EXCLUDED.ends_at, admin_decides = false,
        notice_at = NULL, notice_effective_at = NULL, notice_void_at = NULL, notice_void_told_at = NULL WHERE listing_periods.ended_at IS NULL;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS start_listing_period ON public.properties;
CREATE TRIGGER start_listing_period AFTER INSERT OR UPDATE OF status ON public.properties FOR EACH ROW EXECUTE FUNCTION public.start_listing_period();

-- When the listing ends if nothing else happens (9.1 and 9.3). Null: an offer has been presented, so it doesn't end by itself.
CREATE OR REPLACE FUNCTION public.listing_end_at(_property_id uuid)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN public.offer_presented(l.property_id) THEN NULL
              WHEN public.terms_freeze_at(l.property_id) <= l.ends_at THEN greatest(l.ends_at, public.terms_freeze_at(l.property_id) + interval '90 days')
              ELSE l.ends_at END
    FROM public.listing_periods l WHERE l.property_id = _property_id;
$$;

-- Everything the screens and the job need to know about one listing.
CREATE OR REPLACE FUNCTION public.listing_period_state(_property_id uuid, _now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object('property_id', p.id, 'seller_id', p.seller_id, 'agent_id', to_jsonb(p)->>'listing_agent_id', 'address', p.address, 'city', p.city, 'status', p.status,
    'live', p.status::text = 'listed' AND p.listing_status::text <> 'active' AND l.ended_at IS NULL,
    'published_at', l.published_at, 'ends_at', public.listing_end_at(p.id), 'admin_decides', l.admin_decides, 'terms_freeze_at', public.terms_freeze_at(p.id),
    'offer_presented', public.offer_presented(p.id), 'committed', public.committed_shares(p.id),
    'can_extend', public.terms_freeze_at(p.id) IS NULL AND l.ends_at <= _now + interval '180 days',
    'notice_effective_at', CASE WHEN l.notice_void_at IS NULL THEN l.notice_effective_at END, 'notice_void_at', l.notice_void_at, 'notice_void_told_at', l.notice_void_told_at,
    'ended_at', l.ended_at, 'end_reason', l.end_reason, 'ended_buyers', to_jsonb(l.ended_buyers), 'end_told_at', l.end_told_at)
    FROM public.properties p JOIN public.listing_periods l ON l.property_id = p.id WHERE p.id = _property_id;
$$;

CREATE OR REPLACE FUNCTION public.listing_period_states(_seller uuid DEFAULT NULL, _now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(jsonb_agg(public.listing_period_state(p.id, _now) ORDER BY p.created_at DESC), '[]'::jsonb)
    FROM public.properties p JOIN public.listing_periods l ON l.property_id = p.id
   WHERE CASE WHEN _seller IS NULL THEN (l.ended_at IS NULL AND p.status::text = 'listed' AND p.listing_status::text <> 'active') OR (l.ended_at IS NOT NULL AND l.end_told_at IS NULL) ELSE p.seller_id = _seller END;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 3. Ending a listing
-- ---------------------------------------------------------------------------------------------------------
-- A share that is released because the listing ended has its own word: the buyer didn't withdraw.
ALTER TABLE public.pod_reservations DROP CONSTRAINT IF EXISTS pod_reservations_status_check;
ALTER TABLE public.pod_reservations ADD CONSTRAINT pod_reservations_status_check CHECK (status IN ('reserved', 'withdrawn', 'defaulted', 'listing_ended'));

-- The one way a listing ends. It returns the buyers who have to be told; with ended = false somebody was first.
CREATE OR REPLACE FUNCTION public.end_listing(_property_id uuid, _reason text, _actor uuid, _now timestamptz DEFAULT now(), _contract_on date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _p public.properties%ROWTYPE;
  _buyers uuid[];
  _shares integer;
  _r record;
BEGIN
  SELECT * INTO _p FROM public.properties WHERE id = _property_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Property not found.'; END IF;
  IF _p.status::text <> 'listed' OR EXISTS (SELECT 1 FROM public.listing_periods WHERE property_id = _p.id AND ended_at IS NOT NULL) THEN RETURN jsonb_build_object('ended', false); END IF;
  IF _p.listing_status::text = 'active' THEN RAISE EXCEPTION 'This sale has closed, so there is no listing to end.' USING ERRCODE = 'check_violation'; END IF;

  SELECT COALESCE(array_agg(DISTINCT x.account), '{}') INTO _buyers FROM (
    SELECT buyer_account_id AS account FROM public.pod_reservations WHERE property_id = _p.id AND status = 'reserved'
    UNION SELECT buyer_account_id FROM public.property_priority_ranks WHERE property_id = _p.id AND status = 'active' AND buyer_account_id IS NOT NULL) x;
  SELECT COALESCE(sum(shares_reserved), 0) INTO _shares FROM public.pod_reservations WHERE property_id = _p.id AND status = 'reserved';

  PERFORM set_config('divieight.listing_write', 'internal', true);
  PERFORM set_config('divieight.listing_end', _p.id::text, true);
  UPDATE public.properties SET status = CASE _reason WHEN 'withdrawn' THEN 'withdrawn' WHEN 'period_ended' THEN 'expired' ELSE 'ended' END, listing_status = 'forming' WHERE id = _p.id;
  PERFORM set_config('divieight.listing_end', '', true);
  PERFORM set_config('divieight.listing_write', '', true);

  FOR _r IN UPDATE public.property_priority_ranks SET status = 'released', released_at = clock_timestamp(), release_reason = 'listing_ended'
    WHERE property_id = _p.id AND status = 'active' RETURNING id, buyer_account_id LOOP
    PERFORM public.priority_rank_audit('priority_rank.released', _p.id, jsonb_build_object('rank_id', _r.id, 'buyer_account_id', _r.buyer_account_id, 'reason', 'listing_ended'));
  END LOOP;
  UPDATE public.pod_reservations SET status = 'listing_ended', updated_at = _now WHERE property_id = _p.id AND status = 'reserved';
  UPDATE public.substitution_invitations SET status = 'superseded', responded_at = _now WHERE property_id = _p.id AND status = 'pending';
  UPDATE public.authorization_requests SET status = 'withdrawn' WHERE property_id = _p.id AND status = 'pending';
  UPDATE public.listing_election_changes SET status = 'withdrawn', decided_at = _now WHERE property_id = _p.id AND status = 'pending';
  PERFORM public.close_open_listing_version(_p.id, 'The listing ended.');

  INSERT INTO public.listing_periods (property_id, published_at, ends_at, ended_at, end_reason, ended_by, outside_contract_on, ended_buyers)
    VALUES (_p.id, COALESCE(_p.published_at, _p.created_at), _now, _now, _reason, _actor, _contract_on, _buyers)
    ON CONFLICT (property_id) DO UPDATE SET ended_at = _now, end_reason = _reason, ended_by = _actor, outside_contract_on = _contract_on, ended_buyers = _buyers, admin_decides = false;
  INSERT INTO public.audit_log (actor_id, actor_type, action_type, entity_type, entity_id, metadata)
    VALUES (_actor, CASE WHEN _actor IS NULL THEN 'system' WHEN _actor = _p.seller_id THEN 'seller' ELSE 'admin' END, 'listing.ended', 'property', _p.id::text,
      jsonb_build_object('reason', _reason, 'shares_released', _shares, 'contract_on', _contract_on));
  RETURN jsonb_build_object('ended', true);
END;
$$;

-- The row, locked, for what the seller asks. A reservation can't arrive in between.
CREATE OR REPLACE FUNCTION public.my_live_listing(_property_id uuid, _actor uuid)
RETURNS public.properties LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _p public.properties;
BEGIN
  SELECT * INTO _p FROM public.properties WHERE id = _property_id FOR UPDATE;
  IF NOT FOUND OR _p.seller_id IS DISTINCT FROM _actor THEN RAISE EXCEPTION 'Property not found.'; END IF;
  IF _p.status::text <> 'listed' THEN RAISE EXCEPTION 'This listing is not live.' USING ERRCODE = 'check_violation'; END IF;
  RETURN _p;
END;
$$;

-- 10.1 and 10.2: at once before Terms Freeze; after it, with 14 days' notice while fewer than four shares are committed.
CREATE OR REPLACE FUNCTION public.withdraw_listing(_property_id uuid, _actor uuid, _now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _p public.properties := public.my_live_listing(_property_id, _actor); _l public.listing_periods%ROWTYPE;
BEGIN
  IF public.terms_freeze_at(_p.id) IS NULL THEN RETURN public.end_listing(_p.id, 'withdrawn', _actor, _now); END IF;
  IF public.offer_presented(_p.id) OR public.committed_shares(_p.id) >= 4 THEN
    RAISE EXCEPTION 'Four or more shares are committed, so this listing can no longer be withdrawn (section 10.2 of your Listing Agreement).' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO _l FROM public.listing_periods WHERE property_id = _p.id;
  IF _l.notice_effective_at IS NOT NULL AND _l.notice_void_at IS NULL THEN RAISE EXCEPTION 'You have already given notice.' USING ERRCODE = 'check_violation'; END IF;
  UPDATE public.listing_periods SET notice_at = _now, notice_effective_at = _now + interval '14 days', notice_void_at = NULL, notice_void_told_at = NULL WHERE property_id = _p.id;
  INSERT INTO public.audit_log (actor_id, actor_type, action_type, entity_type, entity_id, metadata)
    VALUES (_actor, 'seller', 'listing.withdrawal_notice', 'property', _p.id::text, jsonb_build_object('effective_at', _now + interval '14 days', 'committed_shares', public.committed_shares(_p.id)));
  RETURN jsonb_build_object('ended', false, 'notice_effective_at', _now + interval '14 days');
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_withdrawal_notice(_property_id uuid, _actor uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _p public.properties := public.my_live_listing(_property_id, _actor);
BEGIN
  UPDATE public.listing_periods SET notice_at = NULL, notice_effective_at = NULL WHERE property_id = _p.id AND notice_effective_at IS NOT NULL AND notice_void_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'There is no notice to take back.' USING ERRCODE = 'check_violation'; END IF;
  INSERT INTO public.audit_log (actor_id, actor_type, action_type, entity_type, entity_id, metadata) VALUES (_actor, 'seller', 'listing.withdrawal_notice_cancelled', 'property', _p.id::text, '{}'::jsonb);
END;
$$;

-- 9.1: another 180 days, before Terms Freeze. Never more than 360 days ahead.
CREATE OR REPLACE FUNCTION public.extend_listing(_property_id uuid, _actor uuid, _now timestamptz DEFAULT now())
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _p public.properties := public.my_live_listing(_property_id, _actor); _end timestamptz;
BEGIN
  IF public.terms_freeze_at(_p.id) IS NOT NULL THEN
    RAISE EXCEPTION 'A buyer has reserved a share, so the listing period can no longer be extended (section 9.1 of your Listing Agreement).' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.listing_periods SET ends_at = greatest(ends_at, _now) + interval '180 days', admin_decides = false
    WHERE property_id = _p.id AND ended_at IS NULL AND ends_at <= _now + interval '180 days' RETURNING ends_at INTO _end;
  IF _end IS NULL THEN RAISE EXCEPTION 'You have already extended this listing. You can extend it again later.' USING ERRCODE = 'check_violation'; END IF;
  INSERT INTO public.audit_log (actor_id, actor_type, action_type, entity_type, entity_id, metadata) VALUES (_actor, 'seller', 'listing.extended', 'property', _p.id::text, jsonb_build_object('ends_at', _end));
  RETURN _end;
END;
$$;

-- 11.1: a contract to sell it elsewhere ends the listing. Once an offer has been presented, the parties and divieight sort it out.
CREATE OR REPLACE FUNCTION public.report_outside_sale(_property_id uuid, _actor uuid, _contract_on date, _now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _p public.properties := public.my_live_listing(_property_id, _actor);
BEGIN
  IF _contract_on IS NULL OR _contract_on > (_now + interval '1 day')::date THEN RAISE EXCEPTION 'Enter the day you signed the contract.' USING ERRCODE = 'check_violation'; END IF;
  IF public.offer_presented(_p.id) THEN RAISE EXCEPTION 'An offer has been presented for this home. Contact divieight about a sale outside the platform.' USING ERRCODE = 'check_violation'; END IF;
  RETURN public.end_listing(_p.id, 'sold_elsewhere', _actor, _now, _contract_on);
END;
$$;

-- The admin: ends a listing whose time is over or whose purchase agreement ended without closing, or gives an older listing 180 days from now.
CREATE OR REPLACE FUNCTION public.admin_decide_listing(_property_id uuid, _admin uuid, _decision text, _now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _l public.listing_periods%ROWTYPE;
BEGIN
  IF NOT public.has_role(_admin, 'admin') THEN RAISE EXCEPTION 'Not authorized.' USING ERRCODE = 'insufficient_privilege'; END IF;
  PERFORM 1 FROM public.properties WHERE id = _property_id FOR UPDATE;
  SELECT * INTO _l FROM public.listing_periods WHERE property_id = _property_id AND ended_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This listing has already ended.' USING ERRCODE = 'check_violation'; END IF;
  IF _decision = 'end' AND _l.admin_decides THEN RETURN public.end_listing(_property_id, 'period_ended', _admin, _now); END IF;
  IF _decision = 'no_closing' AND public.offer_presented(_property_id) THEN RETURN public.end_listing(_property_id, 'no_closing', _admin, _now); END IF;
  IF _decision = 'keep' AND _l.admin_decides THEN
    UPDATE public.listing_periods SET ends_at = _now + interval '180 days', admin_decides = false WHERE property_id = _property_id;
    INSERT INTO public.audit_log (actor_id, actor_type, action_type, entity_type, entity_id, metadata)
      VALUES (_admin, 'admin', 'listing.kept_by_admin', 'property', _property_id::text, jsonb_build_object('ends_at', _now + interval '180 days'));
    RETURN jsonb_build_object('ended', false);
  END IF;
  RAISE EXCEPTION 'That can''t be done for this listing.' USING ERRCODE = 'check_violation';
END;
$$;

-- What the hourly job does: ends one listing if its time, or its notice, is over at _now. Looked at again under the lock, so a share reserved a moment ago counts.
CREATE OR REPLACE FUNCTION public.end_listing_if_due(_property_id uuid, _now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _l public.listing_periods%ROWTYPE;
BEGIN
  PERFORM 1 FROM public.properties WHERE id = _property_id FOR UPDATE;
  SELECT * INTO _l FROM public.listing_periods WHERE property_id = _property_id AND ended_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ended', false); END IF;
  IF _l.notice_effective_at <= _now AND _l.notice_void_at IS NULL AND public.committed_shares(_property_id) < 4 THEN
    RETURN public.end_listing(_property_id, 'withdrawn', NULL, _now);
  END IF;
  IF NOT _l.admin_decides AND public.listing_end_at(_property_id) <= _now THEN RETURN public.end_listing(_property_id, 'period_ended', NULL, _now); END IF;
  RETURN jsonb_build_object('ended', false);
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_notice_void_told(_property_id uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH u AS (UPDATE public.listing_periods SET notice_void_told_at = now() WHERE property_id = _property_id AND notice_void_at IS NOT NULL AND notice_void_told_at IS NULL RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM u);
$$;

CREATE OR REPLACE FUNCTION public.mark_listing_end_told(_property_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE public.listing_periods SET end_told_at = now() WHERE property_id = _property_id AND ended_at IS NOT NULL AND end_told_at IS NULL;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 4. The rules on every write, whoever is writing
-- ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.properties_terms_freeze()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _browser boolean := auth.role() IN ('authenticated', 'anon');
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF _browser AND (OLD.status::text = 'listed' OR public.listing_is_over(OLD.status::text)) THEN
      RAISE EXCEPTION 'A published listing is not deleted. Withdraw it from your dashboard.' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF public.listing_is_over(OLD.status::text) THEN
    IF NEW.status IS DISTINCT FROM OLD.status OR (_browser AND public.listing_facts(NEW) IS DISTINCT FROM public.listing_facts(OLD)) THEN
      RAISE EXCEPTION 'This listing has ended. To list the home again, start a new listing.' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- With shares reserved, a listing ends only through end_listing(), which releases them.
  IF OLD.status::text = 'listed' AND NEW.status::text <> 'listed' AND COALESCE(current_setting('divieight.listing_end', true), '') <> OLD.id::text
     AND EXISTS (SELECT 1 FROM public.pod_reservations r WHERE r.property_id = OLD.id AND r.status = 'reserved') THEN
    RAISE EXCEPTION 'Buyers have reserved shares, so this listing can''t be taken down directly.' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.hard_locked IS TRUE AND NEW.hard_locked IS NOT TRUE THEN RAISE EXCEPTION 'Terms Freeze can''t be undone.' USING ERRCODE = 'check_violation'; END IF;
  IF (NEW.listing_price, NEW.exit_type::text, COALESCE(NEW.retained_shares, 0)) IS DISTINCT FROM (OLD.listing_price, OLD.exit_type::text, COALESCE(OLD.retained_shares, 0))
     AND (OLD.hard_locked IS TRUE OR EXISTS (SELECT 1 FROM public.pod_reservations r WHERE r.property_id = OLD.id)) THEN
    RAISE EXCEPTION 'TERMS_FREEZE: a buyer has reserved a share, so the price, the exit type and the kept shares are fixed.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS properties_terms_freeze ON public.properties;
CREATE TRIGGER properties_terms_freeze BEFORE UPDATE OR DELETE ON public.properties FOR EACH ROW EXECUTE FUNCTION public.properties_terms_freeze();

-- The same for a change that is sent for approval, so nobody approves a price that can't be published. An ended listing is not sent again.
CREATE OR REPLACE FUNCTION public.listing_versions_terms_freeze()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _p public.properties%ROWTYPE;
BEGIN
  SELECT * INTO _p FROM public.properties WHERE id = NEW.property_id;
  IF public.listing_is_over(_p.status::text) THEN RAISE EXCEPTION 'This listing has ended. To list the home again, start a new listing.' USING ERRCODE = 'check_violation'; END IF;
  IF public.terms_freeze_at(_p.id) IS NOT NULL AND (NEW.facts->>'listing_price')::numeric IS DISTINCT FROM _p.listing_price THEN
    RAISE EXCEPTION 'TERMS_FREEZE: a buyer has reserved a share, so the price, the exit type and the kept shares are fixed.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS listing_versions_terms_freeze ON public.listing_versions;
CREATE TRIGGER listing_versions_terms_freeze BEFORE INSERT ON public.listing_versions FOR EACH ROW EXECUTE FUNCTION public.listing_versions_terms_freeze();

-- No share is reserved in a listing that is over, also in the hour before the job ends it. The home row is locked first, so a notice can't take effect in between.
CREATE OR REPLACE FUNCTION public.reservation_listing_open()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _status text; _l public.listing_periods%ROWTYPE;
BEGIN
  IF NEW.status <> 'reserved' OR (TG_OP = 'UPDATE' AND OLD.status = 'reserved') THEN RETURN NEW; END IF;
  SELECT status::text INTO _status FROM public.properties WHERE id = NEW.property_id FOR UPDATE;
  SELECT * INTO _l FROM public.listing_periods WHERE property_id = NEW.property_id;
  IF public.listing_is_over(_status) OR (_l.notice_effective_at <= now() AND _l.notice_void_at IS NULL)
     OR (_l.property_id IS NOT NULL AND NOT _l.admin_decides AND public.listing_end_at(NEW.property_id) <= now()) THEN
    RAISE EXCEPTION 'LISTING_ENDED: this listing has ended.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS reservation_listing_open ON public.pod_reservations;
CREATE TRIGGER reservation_listing_open BEFORE INSERT OR UPDATE OF status ON public.pod_reservations FOR EACH ROW EXECUTE FUNCTION public.reservation_listing_open();

-- 10.2: at four committed shares a notice has no effect. The platform tells the seller.
CREATE OR REPLACE FUNCTION public.reservation_voids_notice()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status = 'reserved' AND public.committed_shares(NEW.property_id) >= 4 THEN
    UPDATE public.listing_periods SET notice_void_at = now() WHERE property_id = NEW.property_id AND ended_at IS NULL AND notice_effective_at IS NOT NULL AND notice_void_at IS NULL;
    IF FOUND THEN
      INSERT INTO public.audit_log (actor_id, actor_type, action_type, entity_type, entity_id, metadata)
        VALUES (NULL, 'system', 'listing.withdrawal_notice_void', 'property', NEW.property_id::text, jsonb_build_object('committed_shares', public.committed_shares(NEW.property_id)));
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS reservation_voids_notice ON public.pod_reservations;
CREATE TRIGGER reservation_voids_notice AFTER INSERT OR UPDATE OF status, shares_reserved ON public.pod_reservations FOR EACH ROW EXECUTE FUNCTION public.reservation_voids_notice();

REVOKE ALL ON FUNCTION public.terms_freeze_at(uuid), public.committed_shares(uuid), public.offer_presented(uuid), public.listing_end_at(uuid), public.listing_period_state(uuid, timestamptz),
  public.listing_period_states(uuid, timestamptz), public.end_listing(uuid, text, uuid, timestamptz, date), public.my_live_listing(uuid, uuid), public.withdraw_listing(uuid, uuid, timestamptz),
  public.cancel_withdrawal_notice(uuid, uuid), public.extend_listing(uuid, uuid, timestamptz), public.report_outside_sale(uuid, uuid, date, timestamptz),
  public.admin_decide_listing(uuid, uuid, text, timestamptz), public.end_listing_if_due(uuid, timestamptz), public.mark_notice_void_told(uuid), public.mark_listing_end_told(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.listing_period_state(uuid, timestamptz), public.listing_period_states(uuid, timestamptz), public.withdraw_listing(uuid, uuid, timestamptz),
  public.cancel_withdrawal_notice(uuid, uuid), public.extend_listing(uuid, uuid, timestamptz), public.report_outside_sale(uuid, uuid, date, timestamptz),
  public.admin_decide_listing(uuid, uuid, text, timestamptz), public.end_listing_if_due(uuid, timestamptz), public.mark_notice_void_told(uuid), public.mark_listing_end_told(uuid) TO service_role;

-- ---------------------------------------------------------------------------------------------------------
-- 5. The listings that are live now
-- ---------------------------------------------------------------------------------------------------------
INSERT INTO public.listing_periods (property_id, published_at, ends_at)
  SELECT p.id, COALESCE(p.published_at, p.created_at), COALESCE(p.published_at, p.created_at) + interval '180 days'
    FROM public.properties p WHERE p.status::text = 'listed' AND p.listing_status::text <> 'active'
  ON CONFLICT (property_id) DO NOTHING;
-- Only rows made just now can be over already: every later listing is ended by the hourly job.
UPDATE public.listing_periods l SET admin_decides = true
 WHERE l.ended_at IS NULL AND NOT l.admin_decides AND public.listing_end_at(l.property_id) <= now()
   AND NOT EXISTS (SELECT 1 FROM public.audit_log a WHERE a.action_type = 'listing.lifecycle_started');
INSERT INTO public.audit_log (actor_id, actor_type, action_type, entity_type, entity_id, metadata)
  SELECT NULL, 'system', 'listing.lifecycle_started', 'platform', 'listing-lifecycle', '{}'::jsonb
   WHERE NOT EXISTS (SELECT 1 FROM public.audit_log a WHERE a.action_type = 'listing.lifecycle_started');

NOTIFY pgrst, 'reload schema';

-- For you to read: live listings that are already older than their period. They stay live. Decide on Admin, Properties.
SELECT p.id, p.address, p.city, p.state, l.published_at, public.listing_end_at(p.id) AS would_have_ended
  FROM public.listing_periods l JOIN public.properties p ON p.id = l.property_id WHERE l.admin_decides AND l.ended_at IS NULL ORDER BY l.published_at;

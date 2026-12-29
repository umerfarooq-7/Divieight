-- Reservation guard: a home can never have more than eight shares taken.
--
-- Run after: account-members.sql and property-agent.sql.
-- Run BEFORE the code that goes with it is released: the reserve button calls reserve_share() below.
-- Safe to re-run. No reservation is changed or deleted.
--
-- What it does:
--   1. reserve_share(): one transaction that locks the home, checks the buyer and the free shares, reserves, and sets the lock status.
--   2. A rule on pod_reservations: more than eight shares, or two active reservations by one account in one home, is refused whoever writes.
--   3. A rule on properties: a seller can't keep more shares than are still free.
--   4. Buyers can no longer write reservations directly. They only read them.
--   5. The last query lists homes that are already over eight. Their reservations stay; new ones are refused. No rows is the good answer.

-- ---------------------------------------------------------------------------------------------------------
-- 1. Shares the seller keeps (the same rule as src/lib/pod.server.ts)
-- ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.kept_shares(_exit_type text, _retained integer)
RETURNS integer LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN _exit_type = 'hybrid_exit' THEN GREATEST(COALESCE(_retained, 0), 0) ELSE 0 END;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 2. The rule on reservations, for every writer
-- ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pod_reservations_eight_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _kept integer;
  _taken integer;
BEGIN
  IF NEW.status IS DISTINCT FROM 'reserved' THEN RETURN NEW; END IF;
  -- A row that is already active and takes no more than before is not a new share: a home that was over eight stays editable.
  IF TG_OP = 'UPDATE' AND OLD.status = 'reserved' AND NEW.property_id = OLD.property_id
     AND NEW.buyer_account_id = OLD.buyer_account_id AND NEW.shares_reserved <= OLD.shares_reserved THEN
    RETURN NEW;
  END IF;

  -- One writer at a time for each home. The counts below are read after the lock, so they include whoever was first.
  SELECT public.kept_shares(p.exit_type::text, p.retained_shares::integer) INTO _kept
    FROM public.properties p WHERE p.id = NEW.property_id FOR UPDATE;

  IF EXISTS (
    SELECT 1 FROM public.pod_reservations r
    WHERE r.property_id = NEW.property_id AND r.buyer_account_id = NEW.buyer_account_id AND r.status = 'reserved' AND r.id <> NEW.id
  ) THEN
    RAISE EXCEPTION 'ALREADY_RESERVED: this account already holds a share in this home.' USING ERRCODE = 'check_violation';
  END IF;

  SELECT COALESCE(SUM(r.shares_reserved), 0) INTO _taken
    FROM public.pod_reservations r WHERE r.property_id = NEW.property_id AND r.status = 'reserved' AND r.id <> NEW.id;
  IF COALESCE(_kept, 0) + _taken + NEW.shares_reserved > 8 THEN
    RAISE EXCEPTION 'POD_FULL: all eight shares of this home are taken.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS pod_reservations_eight_guard ON public.pod_reservations;
CREATE TRIGGER pod_reservations_eight_guard
  BEFORE INSERT OR UPDATE OF status, shares_reserved, property_id, buyer_account_id ON public.pod_reservations
  FOR EACH ROW EXECUTE FUNCTION public.pod_reservations_eight_guard();

-- ---------------------------------------------------------------------------------------------------------
-- 3. The rule on the shares a seller keeps
-- ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.properties_eight_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _new integer := public.kept_shares(NEW.exit_type::text, NEW.retained_shares::integer);
  _taken integer;
BEGIN
  IF _new <= public.kept_shares(OLD.exit_type::text, OLD.retained_shares::integer) THEN RETURN NEW; END IF;
  SELECT COALESCE(SUM(r.shares_reserved), 0) INTO _taken
    FROM public.pod_reservations r WHERE r.property_id = NEW.id AND r.status = 'reserved';
  IF _new + _taken > 8 THEN
    RAISE EXCEPTION 'POD_FULL: buyers have already reserved % of the eight shares.', _taken USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS properties_eight_guard ON public.properties;
CREATE TRIGGER properties_eight_guard
  BEFORE UPDATE OF exit_type, retained_shares ON public.properties
  FOR EACH ROW EXECUTE FUNCTION public.properties_eight_guard();

-- ---------------------------------------------------------------------------------------------------------
-- 4. Reserving one share
-- ---------------------------------------------------------------------------------------------------------
-- Returns {ok, reason, reservation_id, hard_lock_applied, system_lock_applied, available_after}. The reasons are the ones in src/lib/pod.ts.
-- Only the server calls it: it has already checked who is signed in.
CREATE OR REPLACE FUNCTION public.reserve_share(p_property_id uuid, p_buyer_account_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _p public.properties%ROWTYPE;
  _b public.buyer_accounts%ROWTYPE;
  _free integer;
  _id uuid;
  _hard boolean;
  _full boolean;
BEGIN
  SELECT * INTO _p FROM public.properties WHERE id = p_property_id FOR UPDATE;
  IF NOT FOUND OR _p.status::text IS DISTINCT FROM 'listed' OR _p.listing_status::text NOT IN ('forming', 'system_lock') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;

  SELECT * INTO _b FROM public.buyer_accounts WHERE id = p_buyer_account_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'no_buyer_account'); END IF;
  IF _b.liquidity_verified IS NOT TRUE THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_liquidity_verified'); END IF;
  IF _b.golden_ticket_issued IS NOT TRUE THEN RETURN jsonb_build_object('ok', false, 'reason', 'no_golden_ticket'); END IF;
  IF _b.tether_status IS DISTINCT FROM 'tethered' THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_tethered'); END IF;

  IF EXISTS (SELECT 1 FROM public.pod_reservations WHERE property_id = _p.id AND buyer_account_id = _b.id AND status = 'reserved') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'already_reserved');
  END IF;
  -- The buyer's agent may not be the one who listed this home.
  IF _p.listing_agent_id IS NOT NULL AND _p.listing_agent_id = public.effective_resident_agent(_b.id, _p.id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'dual_agency_conflict');
  END IF;

  SELECT 8 - public.kept_shares(_p.exit_type::text, _p.retained_shares::integer) - COALESCE(SUM(r.shares_reserved), 0) INTO _free
    FROM public.pod_reservations r WHERE r.property_id = _p.id AND r.status = 'reserved';
  IF _free < 1 THEN RETURN jsonb_build_object('ok', false, 'reason', 'sold_out'); END IF;

  INSERT INTO public.pod_reservations (property_id, buyer_account_id, shares_reserved, status)
  VALUES (_p.id, _b.id, 1, 'reserved') RETURNING id INTO _id;

  _hard := _p.hard_locked IS NOT TRUE;
  _full := _free = 1 AND _p.listing_status::text <> 'system_lock';
  IF _hard THEN UPDATE public.properties SET hard_locked = true, hard_locked_at = now() WHERE id = _p.id; END IF;
  IF _full THEN UPDATE public.properties SET listing_status = 'system_lock' WHERE id = _p.id; END IF;

  RETURN jsonb_build_object('ok', true, 'reason', 'ok', 'reservation_id', _id,
    'hard_lock_applied', _hard, 'system_lock_applied', _full, 'available_after', _free - 1);
END;
$$;
REVOKE ALL ON FUNCTION public.reserve_share(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_share(uuid, uuid) TO service_role;

-- ---------------------------------------------------------------------------------------------------------
-- 5. Buyers read reservations; only the server writes them
-- ---------------------------------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Buyers can create their own reservations" ON public.pod_reservations;
DROP POLICY IF EXISTS "Buyers can update their own reservations" ON public.pod_reservations;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.pod_reservations FROM anon, authenticated;

-- The older reserve function skipped the vetting checks and could be called from a browser. The platform no longer uses it.
DO $$
BEGIN
  IF to_regprocedure('public.reserve_share_with_agent(uuid, uuid, uuid, boolean)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.reserve_share_with_agent(uuid, uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
  END IF;
END;
$$;

NOTIFY pgrst, 'reload schema';

-- ---------------------------------------------------------------------------------------------------------
-- 6. Homes already over eight shares (also shown on the admin Pods page). No rows is the good answer.
-- ---------------------------------------------------------------------------------------------------------
SELECT p.id, p.address, p.city, p.state, public.kept_shares(p.exit_type::text, p.retained_shares::integer) AS kept_by_seller, SUM(r.shares_reserved) AS reserved
FROM public.properties p JOIN public.pod_reservations r ON r.property_id = p.id AND r.status = 'reserved'
GROUP BY p.id, p.address, p.city, p.state, p.exit_type, p.retained_shares
HAVING public.kept_shares(p.exit_type::text, p.retained_shares::integer) + SUM(r.shares_reserved) > 8;

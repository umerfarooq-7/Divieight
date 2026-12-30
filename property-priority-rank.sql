-- Priority Rank for each home, and the enrollment fee kept apart from it (PRA v16 1.3, 1.4, 5.2; Terms 6).
--
-- Run after: reservation-guard.sql, protect-buyer-status.sql, one-account-one-fee.sql, resale-completion.sql and listing-agreement-rev5.sql.
-- Run it right after the code that goes with it is live: that code reads buyer_accounts.enrollment_paid_at.
-- Safe to re-run. No reservation, payment or signature is changed. The old column buyer_accounts.priority_rank_timestamp stays, but nothing writes it any more.
--
-- What it does:
--   1. buyer_accounts.enrollment_paid_at: when the enrollment fee was paid. Filled from the old column. The 12-month term counts from it.
--   2. property_priority_ranks: one row per account (or per seller who keeps shares) and home. The time is set here and never changes.
--      A released rank never comes back: new interest is a new row with a new time.
--   3. A reservation gives the rank, if the buyer had not shown interest before. Leaving the group, or a default, ends it.
--      A buyer who joins after someone left the group ranks after everyone already in it.
--   4. One home at a time: interest in, or a share of, another home ends the earlier rank. Homes that have closed don't count: an owner keeps that rank.
--   5. When a share is sold later, its rank goes to the new Owner.
--   6. People and homes that are in a group now get a rank with their old time, so nobody's place changes. The reason says "migrated".
--   7. A signed-in buyer, or a visitor, can no longer read who else reserved in a home, or when.
--   8. The last query lists accounts with a share in two open groups from before this rule. No rows is the good answer. Nobody is taken out of a group.

-- ---------------------------------------------------------------------------------------------------------
-- 1. The fee
-- ---------------------------------------------------------------------------------------------------------
ALTER TABLE public.buyer_accounts ADD COLUMN IF NOT EXISTS enrollment_paid_at timestamptz;
UPDATE public.buyer_accounts SET enrollment_paid_at = priority_rank_timestamp WHERE enrollment_paid_at IS NULL AND priority_rank_timestamp IS NOT NULL;
COMMENT ON COLUMN public.buyer_accounts.enrollment_paid_at IS 'When the Platform Enrollment Fee was paid. The 12-month term counts from it.';
COMMENT ON COLUMN public.buyer_accounts.priority_rank_timestamp IS 'Not used any more: see enrollment_paid_at and property_priority_ranks.';

-- ---------------------------------------------------------------------------------------------------------
-- 2. The ranks
-- ---------------------------------------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS public.property_priority_ranks_seq;
REVOKE ALL ON SEQUENCE public.property_priority_ranks_seq FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE IF NOT EXISTS public.property_priority_ranks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Two people in the same millisecond: the one written first is first. A rank that goes to a new Owner keeps this place too.
  seq bigint NOT NULL DEFAULT nextval('public.property_priority_ranks_seq'),
  property_id uuid NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  buyer_account_id uuid REFERENCES public.buyer_accounts(id) ON DELETE CASCADE,
  -- A seller who keeps shares is ranked like a buyer.
  seller_id uuid,
  ranked_at timestamptz(3) NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'released', 'transferred')),
  -- Why it was given: interest, reserved, joined_after_departure, seller_kept_share, bought_share, migrated.
  reason text NOT NULL,
  released_at timestamptz,
  -- Why it ended: interest_in_another_home, left_group, default, joined_after_departure, enrollment_ended, seller_sells_all, share_sold.
  release_reason text,
  transferred_to uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(buyer_account_id, seller_id) = 1),
  CHECK ((status = 'active') = (released_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS property_priority_ranks_one_per_buyer ON public.property_priority_ranks (property_id, buyer_account_id) WHERE status = 'active' AND buyer_account_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS property_priority_ranks_one_per_seller ON public.property_priority_ranks (property_id, seller_id) WHERE status = 'active' AND seller_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS property_priority_ranks_buyer_idx ON public.property_priority_ranks (buyer_account_id, status);

ALTER TABLE public.property_priority_ranks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.property_priority_ranks FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.property_priority_ranks TO authenticated, service_role;
-- Each account reads its own rank, a seller theirs, the admin all. Nobody sees another buyer's time.
DROP POLICY IF EXISTS "Own priority ranks" ON public.property_priority_ranks;
CREATE POLICY "Own priority ranks" ON public.property_priority_ranks FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR seller_id = auth.uid() OR (buyer_account_id IS NOT NULL AND public.is_my_buyer_account(buyer_account_id)));

-- The person, the home and the time of a rank never change, and an ended rank never comes back. Rows go only with the home or the account.
CREATE OR REPLACE FUNCTION public.property_priority_rank_record()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() < 2 THEN RAISE EXCEPTION 'A Priority Rank record is never deleted.' USING ERRCODE = 'check_violation'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'active' OR NEW.status = 'active'
     OR (NEW.id, NEW.seq, NEW.property_id, NEW.ranked_at, NEW.reason, NEW.created_at) IS DISTINCT FROM (OLD.id, OLD.seq, OLD.property_id, OLD.ranked_at, OLD.reason, OLD.created_at)
     OR NEW.buyer_account_id IS DISTINCT FROM OLD.buyer_account_id OR NEW.seller_id IS DISTINCT FROM OLD.seller_id THEN
    RAISE EXCEPTION 'A Priority Rank is never changed. It ends, and new interest gives a new one.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS property_priority_rank_record ON public.property_priority_ranks;
CREATE TRIGGER property_priority_rank_record BEFORE UPDATE OR DELETE ON public.property_priority_ranks
  FOR EACH ROW EXECUTE FUNCTION public.property_priority_rank_record();

-- ---------------------------------------------------------------------------------------------------------
-- 3. Giving and ending a rank
-- ---------------------------------------------------------------------------------------------------------
-- A home whose group is still coming together or closing. After closing it is 'active', and its owners keep their rank whatever they do elsewhere.
CREATE OR REPLACE FUNCTION public.home_group_is_open(_property uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.properties WHERE id = _property AND listing_status::text IN ('forming', 'system_lock', 'closing_ready'));
$$;

CREATE OR REPLACE FUNCTION public.priority_rank_audit(_action text, _property uuid, _meta jsonb)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.audit_log (actor_id, actor_type, action_type, entity_type, entity_id, metadata) VALUES (NULL, 'system', _action, 'property', _property::text, _meta);
$$;

CREATE OR REPLACE FUNCTION public.release_priority_rank(_property uuid, _account uuid, _reason text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _r record; _n integer := 0;
BEGIN
  FOR _r IN UPDATE public.property_priority_ranks SET status = 'released', released_at = clock_timestamp(), release_reason = _reason
    WHERE property_id = _property AND buyer_account_id = _account AND status = 'active' RETURNING id LOOP
    PERFORM public.priority_rank_audit('priority_rank.released', _property, jsonb_build_object('rank_id', _r.id, 'buyer_account_id', _account, 'reason', _reason));
    _n := _n + 1;
  END LOOP;
  RETURN _n;
END;
$$;

CREATE OR REPLACE FUNCTION public.give_priority_rank(_property uuid, _account uuid, _reason text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _id uuid;
BEGIN
  INSERT INTO public.property_priority_ranks (property_id, buyer_account_id, ranked_at, reason)
    VALUES (_property, _account, date_trunc('milliseconds', clock_timestamp()), _reason) RETURNING id INTO _id;
  PERFORM public.priority_rank_audit('priority_rank.given', _property, jsonb_build_object('rank_id', _id, 'buyer_account_id', _account, 'reason', _reason));
  RETURN _id;
END;
$$;

-- Ends the account's rank in every other open home. A group the account is still in stops it: that has to be left first.
CREATE OR REPLACE FUNCTION public.release_other_ranks(_property uuid, _account uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _r record;
BEGIN
  IF EXISTS (SELECT 1 FROM public.pod_reservations r WHERE r.buyer_account_id = _account AND r.status = 'reserved' AND r.property_id <> _property AND public.home_group_is_open(r.property_id)) THEN
    RAISE EXCEPTION 'IN_ANOTHER_GROUP: this account has a share in another home. Leave that group first.' USING ERRCODE = 'check_violation';
  END IF;
  FOR _r IN SELECT DISTINCT property_id FROM public.property_priority_ranks
    WHERE buyer_account_id = _account AND status = 'active' AND property_id <> _property AND public.home_group_is_open(property_id) LOOP
    PERFORM public.release_priority_rank(_r.property_id, _account, 'interest_in_another_home');
  END LOOP;
END;
$$;

-- Every reservation passes here, whichever way it was made.
CREATE OR REPLACE FUNCTION public.pod_reservation_priority_rank()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _joined boolean := NEW.status = 'reserved' AND (TG_OP = 'INSERT' OR OLD.status <> 'reserved');
  _left boolean := TG_OP = 'UPDATE' AND OLD.status = 'reserved' AND NEW.status <> 'reserved';
  _others boolean;
BEGIN
  IF _joined THEN
    PERFORM 1 FROM public.buyer_accounts WHERE id = NEW.buyer_account_id FOR UPDATE;
    PERFORM public.release_other_ranks(NEW.property_id, NEW.buyer_account_id);
    -- 5.2: joining after someone left ranks after everyone already in the group, also when interest was shown earlier.
    SELECT EXISTS (SELECT 1 FROM public.pod_reservations r WHERE r.property_id = NEW.property_id AND r.status = 'reserved' AND r.buyer_account_id <> NEW.buyer_account_id)
        OR EXISTS (SELECT 1 FROM public.property_priority_ranks k WHERE k.property_id = NEW.property_id AND k.seller_id IS NOT NULL AND k.status = 'active') INTO _others;
    IF NOT EXISTS (SELECT 1 FROM public.pod_reservations r WHERE r.property_id = NEW.property_id AND r.buyer_account_id = NEW.buyer_account_id AND r.status = 'reserved' AND r.id <> NEW.id)
       AND _others AND EXISTS (SELECT 1 FROM public.pod_reservations r WHERE r.property_id = NEW.property_id AND r.status IN ('withdrawn', 'defaulted')) THEN
      PERFORM public.release_priority_rank(NEW.property_id, NEW.buyer_account_id, 'joined_after_departure');
      PERFORM public.give_priority_rank(NEW.property_id, NEW.buyer_account_id, 'joined_after_departure');
    ELSIF NOT EXISTS (SELECT 1 FROM public.property_priority_ranks WHERE property_id = NEW.property_id AND buyer_account_id = NEW.buyer_account_id AND status = 'active') THEN
      PERFORM public.give_priority_rank(NEW.property_id, NEW.buyer_account_id, 'reserved');
    END IF;
  ELSIF _left AND NOT EXISTS (SELECT 1 FROM public.pod_reservations r WHERE r.property_id = NEW.property_id AND r.buyer_account_id = NEW.buyer_account_id AND r.status = 'reserved' AND r.id <> NEW.id) THEN
    PERFORM public.release_priority_rank(NEW.property_id, NEW.buyer_account_id, CASE WHEN NEW.status = 'defaulted' THEN 'default' ELSE 'left_group' END);
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS pod_reservation_priority_rank ON public.pod_reservations;
CREATE TRIGGER pod_reservation_priority_rank AFTER INSERT OR UPDATE OF status ON public.pod_reservations
  FOR EACH ROW EXECUTE FUNCTION public.pod_reservation_priority_rank();

-- ---------------------------------------------------------------------------------------------------------
-- 4. "I'm interested in this home", and reserving while in another group
-- ---------------------------------------------------------------------------------------------------------
-- Leaves the groups the buyer agreed to leave. Only a group that is not full can be left (the same rule as withdrawing).
CREATE OR REPLACE FUNCTION public.leave_groups(_account uuid, _leave uuid[], _property uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _r record; _left jsonb := '[]'::jsonb;
BEGIN
  FOR _r IN SELECT r.id, r.property_id, r.shares_reserved FROM public.pod_reservations r JOIN public.properties p ON p.id = r.property_id
    WHERE r.buyer_account_id = _account AND r.status = 'reserved' AND r.property_id <> _property AND r.id = ANY (COALESCE(_leave, ARRAY[]::uuid[]))
      AND p.listing_status::text = 'forming' ORDER BY r.property_id FOR UPDATE OF r LOOP
    UPDATE public.pod_reservations SET status = 'withdrawn' WHERE id = _r.id;
    _left := _left || jsonb_build_object('reservation_id', _r.id, 'property_id', _r.property_id, 'shares', _r.shares_reserved);
  END LOOP;
  RETURN _left;
END;
$$;

CREATE OR REPLACE FUNCTION public.indicate_interest(_property uuid, _account uuid, _leave uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _b public.buyer_accounts%ROWTYPE; _left jsonb; _rank public.property_priority_ranks%ROWTYPE;
BEGIN
  SELECT * INTO _b FROM public.buyer_accounts WHERE id = _account FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'no_buyer_account'); END IF;
  IF _b.enrollment_paid_at IS NULL OR _b.enrollment_paid_at + interval '365 days' < now() THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_enrolled'); END IF;
  SELECT * INTO _rank FROM public.property_priority_ranks WHERE property_id = _property AND buyer_account_id = _account AND status = 'active';
  IF FOUND THEN RETURN jsonb_build_object('ok', true, 'reason', 'already', 'ranked_at', _rank.ranked_at, 'left', '[]'::jsonb); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.properties WHERE id = _property AND status::text = 'listed' AND listing_status::text = 'forming') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_open');
  END IF;
  _left := public.leave_groups(_account, _leave, _property);
  PERFORM public.release_other_ranks(_property, _account);
  PERFORM public.give_priority_rank(_property, _account, 'interest');
  SELECT * INTO _rank FROM public.property_priority_ranks WHERE property_id = _property AND buyer_account_id = _account AND status = 'active';
  RETURN jsonb_build_object('ok', true, 'reason', 'ok', 'ranked_at', _rank.ranked_at, 'left', _left);
END;
$$;

-- Leaves the other groups and reserves here in one step. If the share can't be reserved, the buyer is still in the group they had.
CREATE OR REPLACE FUNCTION public.reserve_share_and_leave(p_property_id uuid, p_buyer_account_id uuid, p_leave uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _made jsonb; _left jsonb;
BEGIN
  BEGIN
    _left := public.leave_groups(p_buyer_account_id, p_leave, p_property_id);
    _made := public.reserve_share(p_property_id, p_buyer_account_id);
    IF (_made->>'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'UNDO_LEAVING'; END IF;
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'UNDO_LEAVING' THEN RAISE; END IF;
    RETURN _made;
  END;
  RETURN _made || jsonb_build_object('left', _left);
END;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 5. When the enrollment ends
-- ---------------------------------------------------------------------------------------------------------
-- The fee's time is cleared when a stalled enrollment lapses: the ranks in open homes end with it.
CREATE OR REPLACE FUNCTION public.buyer_enrollment_ended()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _r record;
BEGIN
  FOR _r IN SELECT property_id FROM public.property_priority_ranks WHERE buyer_account_id = NEW.id AND status = 'active' AND public.home_group_is_open(property_id) LOOP
    PERFORM public.release_priority_rank(_r.property_id, NEW.id, 'enrollment_ended');
  END LOOP;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS buyer_enrollment_ended ON public.buyer_accounts;
CREATE TRIGGER buyer_enrollment_ended AFTER UPDATE OF enrollment_paid_at ON public.buyer_accounts
  FOR EACH ROW WHEN (OLD.enrollment_paid_at IS NOT NULL AND NEW.enrollment_paid_at IS NULL) EXECUTE FUNCTION public.buyer_enrollment_ended();

-- Run by the enrollment maintenance job. A group that is already full is on its way to closing, so a rank there stays.
CREATE OR REPLACE FUNCTION public.end_ranks_after_term(_now timestamptz, _skip uuid[])
RETURNS TABLE (buyer_account_id uuid, property_id uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE _r record;
BEGIN
  FOR _r IN SELECT k.buyer_account_id AS a, k.property_id AS p FROM public.property_priority_ranks k
      JOIN public.buyer_accounts b ON b.id = k.buyer_account_id JOIN public.properties h ON h.id = k.property_id
    WHERE k.status = 'active' AND b.enrollment_paid_at + interval '365 days' < _now AND NOT (b.id = ANY (COALESCE(_skip, ARRAY[]::uuid[])))
      AND (h.listing_status::text = 'forming' OR (h.listing_status::text IN ('system_lock', 'closing_ready')
        AND NOT EXISTS (SELECT 1 FROM public.pod_reservations r WHERE r.property_id = h.id AND r.buyer_account_id = b.id AND r.status = 'reserved'))) LOOP
    IF public.release_priority_rank(_r.p, _r.a, 'enrollment_ended') > 0 THEN
      buyer_account_id := _r.a; property_id := _r.p;
      RETURN NEXT;
    END IF;
  END LOOP;
END;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 6. A share sold later: the rank goes with it
-- ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.priority_rank_follows_share()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _old public.property_priority_ranks%ROWTYPE; _new uuid; _still boolean;
BEGIN
  SELECT * INTO _old FROM public.property_priority_ranks k WHERE k.property_id = NEW.property_id AND k.status = 'active'
    AND ((NEW.from_buyer_account_id IS NOT NULL AND k.buyer_account_id = NEW.from_buyer_account_id) OR (NEW.from_buyer_account_id IS NULL AND k.seller_id = NEW.from_seller_id)) FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- An Owner who buys another share keeps the rank they have.
  SELECT id INTO _new FROM public.property_priority_ranks k WHERE k.property_id = NEW.property_id AND k.status = 'active'
    AND ((NEW.to_buyer_account_id IS NOT NULL AND k.buyer_account_id = NEW.to_buyer_account_id) OR (NEW.to_buyer_account_id IS NULL AND k.seller_id = NEW.to_seller_id));
  IF _new IS NULL THEN
    INSERT INTO public.property_priority_ranks (property_id, buyer_account_id, seller_id, ranked_at, seq, reason, created_at)
      VALUES (NEW.property_id, NEW.to_buyer_account_id, CASE WHEN NEW.to_buyer_account_id IS NULL THEN NEW.to_seller_id END, _old.ranked_at, _old.seq, 'bought_share', clock_timestamp()) RETURNING id INTO _new;
  END IF;
  -- The seller of one of two shares still owns the other, with their rank.
  SELECT EXISTS (SELECT 1 FROM public.cap_table_entries c WHERE c.property_id = NEW.property_id
    AND ((NEW.from_buyer_account_id IS NOT NULL AND c.buyer_account_id = NEW.from_buyer_account_id) OR (NEW.from_buyer_account_id IS NULL AND c.seller_id = NEW.from_seller_id))) INTO _still;
  IF NOT _still THEN
    UPDATE public.property_priority_ranks SET status = 'transferred', released_at = clock_timestamp(), release_reason = 'share_sold', transferred_to = _new WHERE id = _old.id;
  END IF;
  PERFORM public.priority_rank_audit('priority_rank.transferred', NEW.property_id, jsonb_build_object('rank_id', _old.id, 'to_rank_id', _new, 'share_number', NEW.share_number, 'sale_id', NEW.resale_transaction_id));
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS priority_rank_follows_share ON public.cap_table_history;
CREATE TRIGGER priority_rank_follows_share AFTER INSERT ON public.cap_table_history FOR EACH ROW EXECUTE FUNCTION public.priority_rank_follows_share();

-- ---------------------------------------------------------------------------------------------------------
-- 7. A seller who keeps a share (Operating Agreement 6.a.6)
-- ---------------------------------------------------------------------------------------------------------
-- The time is the signature of the Listing Agreement, or the confirmed change when the seller chose to keep a share later.
CREATE OR REPLACE FUNCTION public.sync_seller_rank(_property uuid, _migrating boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _p public.properties%ROWTYPE; _signed timestamptz; _changed timestamptz; _at timestamptz; _id uuid;
BEGIN
  SELECT * INTO _p FROM public.properties WHERE id = _property;
  IF NOT FOUND OR _p.seller_id IS NULL OR NOT public.home_group_is_open(_property) AND NOT _migrating THEN RETURN; END IF;
  IF public.kept_shares(_p.exit_type::text, _p.retained_shares::integer) = 0 THEN
    FOR _id IN UPDATE public.property_priority_ranks SET status = 'released', released_at = clock_timestamp(), release_reason = 'seller_sells_all'
      WHERE property_id = _property AND seller_id IS NOT NULL AND status = 'active' RETURNING id LOOP
      PERFORM public.priority_rank_audit('priority_rank.released', _property, jsonb_build_object('rank_id', _id, 'seller_id', _p.seller_id, 'reason', 'seller_sells_all'));
    END LOOP;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.property_priority_ranks WHERE property_id = _property AND seller_id = _p.seller_id AND (status = 'active' OR _migrating)) THEN RETURN; END IF;
  -- After closing, a seller who has sold every kept share owns nothing here.
  IF _migrating AND NOT public.home_group_is_open(_property) AND NOT EXISTS (SELECT 1 FROM public.cap_table_entries WHERE property_id = _property AND seller_id = _p.seller_id) THEN RETURN; END IF;
  SELECT min(created_at) INTO _signed FROM public.signed_documents WHERE property_id = _property AND document_type = 'listing_agreement';
  IF _signed IS NULL AND NOT _migrating THEN RETURN; END IF;
  SELECT max(decided_at) INTO _changed FROM public.listing_election_changes WHERE property_id = _property AND status = 'confirmed' AND from_retained_shares = 0 AND to_retained_shares > 0;
  -- A choice made again after a rank ended is a new choice, so it gets a new time.
  _at := CASE WHEN EXISTS (SELECT 1 FROM public.property_priority_ranks WHERE property_id = _property AND seller_id = _p.seller_id) THEN clock_timestamp()
              ELSE COALESCE(_changed, _signed, _p.created_at) END;
  INSERT INTO public.property_priority_ranks (property_id, seller_id, ranked_at, reason)
    VALUES (_property, _p.seller_id, date_trunc('milliseconds', _at), CASE WHEN _migrating THEN 'migrated' ELSE 'seller_kept_share' END) RETURNING id INTO _id;
  PERFORM public.priority_rank_audit('priority_rank.given', _property, jsonb_build_object('rank_id', _id, 'seller_id', _p.seller_id, 'reason', CASE WHEN _migrating THEN 'migrated' ELSE 'seller_kept_share' END));
END;
$$;

CREATE OR REPLACE FUNCTION public.seller_rank_after_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.sync_seller_rank((to_jsonb(NEW)->>'property_id')::uuid, false);
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS seller_rank_after_signing ON public.signed_documents;
CREATE TRIGGER seller_rank_after_signing AFTER INSERT ON public.signed_documents
  FOR EACH ROW WHEN (NEW.document_type = 'listing_agreement' AND NEW.property_id IS NOT NULL) EXECUTE FUNCTION public.seller_rank_after_change();
DROP TRIGGER IF EXISTS seller_rank_after_election ON public.listing_election_changes;
CREATE TRIGGER seller_rank_after_election AFTER UPDATE OF status ON public.listing_election_changes
  FOR EACH ROW WHEN (NEW.status = 'confirmed' AND OLD.status IS DISTINCT FROM 'confirmed') EXECUTE FUNCTION public.seller_rank_after_change();

-- ---------------------------------------------------------------------------------------------------------
-- 8. Groups and owners there are now
-- ---------------------------------------------------------------------------------------------------------
-- The order of today: priority_rank, then the old time, then the account id. The new time never puts anyone before a person they were behind.
WITH holders AS (
  SELECT r.property_id, r.buyer_account_id, min(r.reserved_at) AS since FROM public.pod_reservations r WHERE r.status = 'reserved' GROUP BY 1, 2
  UNION
  SELECT c.property_id, c.buyer_account_id, min(COALESCE(c.acquisition_date, now())) FROM public.cap_table_entries c
   WHERE c.buyer_account_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.pod_reservations r WHERE r.property_id = c.property_id AND r.buyer_account_id = c.buyer_account_id AND r.status = 'reserved') GROUP BY 1, 2
), placed AS (
  SELECT h.property_id, h.buyer_account_id, row_number() OVER w AS place,
         max(COALESCE(b.priority_rank_timestamp, b.enrollment_paid_at, h.since)) OVER w AS at
    FROM holders h JOIN public.buyer_accounts b ON b.id = h.buyer_account_id
  WINDOW w AS (PARTITION BY h.property_id ORDER BY b.priority_rank NULLS LAST, COALESCE(b.priority_rank_timestamp, b.enrollment_paid_at) NULLS LAST, h.buyer_account_id
               ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
), made AS (
  INSERT INTO public.property_priority_ranks (property_id, buyer_account_id, ranked_at, reason)
    SELECT p.property_id, p.buyer_account_id, date_trunc('milliseconds', p.at), 'migrated' FROM placed p
     WHERE NOT EXISTS (SELECT 1 FROM public.property_priority_ranks k WHERE k.property_id = p.property_id AND k.buyer_account_id = p.buyer_account_id)
     ORDER BY p.property_id, p.place
  RETURNING id, property_id, buyer_account_id
)
INSERT INTO public.audit_log (actor_id, actor_type, action_type, entity_type, entity_id, metadata)
  SELECT NULL, 'system', 'priority_rank.given', 'property', property_id::text, jsonb_build_object('rank_id', id, 'buyer_account_id', buyer_account_id, 'reason', 'migrated') FROM made;

DO $$
DECLARE _id uuid;
BEGIN
  FOR _id IN SELECT p.id FROM public.properties p WHERE public.kept_shares(p.exit_type::text, p.retained_shares::integer) > 0
    AND (EXISTS (SELECT 1 FROM public.signed_documents d WHERE d.property_id = p.id AND d.document_type = 'listing_agreement')
      OR EXISTS (SELECT 1 FROM public.pod_reservations r WHERE r.property_id = p.id) OR EXISTS (SELECT 1 FROM public.cap_table_entries c WHERE c.property_id = p.id AND c.seller_id = p.seller_id)) LOOP
    PERFORM public.sync_seller_rank(_id, true);
  END LOOP;
END;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 9. Who may call what, and who may read reservations
-- ---------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.home_group_is_open(uuid), public.priority_rank_audit(text, uuid, jsonb), public.release_priority_rank(uuid, uuid, text), public.give_priority_rank(uuid, uuid, text),
  public.release_other_ranks(uuid, uuid), public.leave_groups(uuid, uuid[], uuid), public.indicate_interest(uuid, uuid, uuid[]), public.reserve_share_and_leave(uuid, uuid, uuid[]),
  public.end_ranks_after_term(timestamptz, uuid[]), public.sync_seller_rank(uuid, boolean), public.pod_reservation_priority_rank(), public.buyer_enrollment_ended(),
  public.priority_rank_follows_share(), public.seller_rank_after_change() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.indicate_interest(uuid, uuid, uuid[]), public.reserve_share_and_leave(uuid, uuid, uuid[]), public.end_ranks_after_term(timestamptz, uuid[]) TO service_role;

-- Without an earlier interest, a reservation's time is the rank time. The public pages need only how many shares are taken.
DROP POLICY IF EXISTS "Anyone can view reservations on listed properties" ON public.pod_reservations;
DROP POLICY IF EXISTS "Visitors count the reserved shares of listed homes" ON public.pod_reservations;
CREATE POLICY "Visitors count the reserved shares of listed homes" ON public.pod_reservations FOR SELECT TO anon
  USING (EXISTS (SELECT 1 FROM public.properties p WHERE p.id = property_id AND p.status = 'listed'));
REVOKE SELECT ON public.pod_reservations FROM anon;
GRANT SELECT (property_id, shares_reserved, status) ON public.pod_reservations TO anon;

DO $$ BEGIN
  IF to_regprocedure('public.audit_row_change()') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS audit_row_change_property_priority_ranks ON public.property_priority_ranks;
    CREATE TRIGGER audit_row_change_property_priority_ranks AFTER INSERT OR UPDATE OR DELETE ON public.property_priority_ranks
      FOR EACH ROW EXECUTE FUNCTION public.audit_row_change('false', 'id', 'status,reason,property_id');
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

-- ---------------------------------------------------------------------------------------------------------
-- 10. Accounts with a share in two open groups, from before the rule. No rows is the good answer.
-- ---------------------------------------------------------------------------------------------------------
SELECT b.id AS buyer_account_id, b.email, count(DISTINCT r.property_id) AS open_groups
FROM public.buyer_accounts b JOIN public.pod_reservations r ON r.buyer_account_id = b.id AND r.status = 'reserved'
WHERE public.home_group_is_open(r.property_id) GROUP BY b.id, b.email HAVING count(DISTINCT r.property_id) > 1;

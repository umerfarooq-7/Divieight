-- Client change C3, without the limit on how many shares a Hybrid Exit seller keeps (that part is postponed).
-- (Listing Agreement Revision 5, sections 6.3 and 13; Terms section 7; Operating Agreement 6.h.)
-- Run in the Supabase SQL editor AFTER listing-agreement-rev5.sql, resale-completion.sql, protect-buyer-status.sql, seller-w9.sql, vetting-order.sql and
-- consent-package.sql. Safe to run again.
--
--   1. The fee for kept shares (the first is free, each further one costs $2,570): recorded by the server only, tied to one home, and good for 12 months if that
--      home's listing ends without a closing.
--   2. Vetting of a seller who keeps shares. It uses the buyers' own tables: the seller gets a vetting record there, which is never a buyer and can never
--      reserve a share or get a Golden Ticket.
--   3. A listing with kept shares is not published before that vetting is complete.
--   4. No owner gets a third share by a reservation, a resale or the right of first refusal. What a seller keeps when they list is not limited here.
--
-- Nothing signed, paid or logged is changed or deleted.

-- ---------------------------------------------------------------------------------------------------------
-- 1. The fee for kept shares
-- ---------------------------------------------------------------------------------------------------------
-- A browser could write a payment row itself, and call it paid. Only the server does now.
DROP POLICY IF EXISTS "Sellers create own enrollment payments" ON public.enrollment_payments;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.enrollment_payments FROM anon, authenticated;

-- A listing that ended without a closing. (Withdrawal and the end of the listing period come with the listing lifecycle change; it uses these words.)
CREATE OR REPLACE FUNCTION public.listing_ended_unsold(_status text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT COALESCE(_status, '') IN ('withdrawn', 'expired', 'ended', 'cancelled'); $$;

-- The same words, upper or lower case and extra spaces aside.
CREATE OR REPLACE FUNCTION public.home_key(_address text, _city text, _state text, _zip text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT regexp_replace(lower(COALESCE(_address, '') || ',' || COALESCE(_city, '') || ',' || COALESCE(_state, '') || ',' || COALESCE(_zip, '')), '[^a-z0-9,]+', '', 'g');
$$;

-- How many share fees the paid payments of one home cover ($2,570 each).
CREATE OR REPLACE FUNCTION public.home_fees_paid(_property_id uuid)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(sum(amount_cents / 257000), 0)::integer FROM public.enrollment_payments WHERE property_id = _property_id AND status = 'paid';
$$;

-- The payments that can still be used for this home, in the order they are used. First one whose listing of the same home ended without a closing, for 12 months
-- from the payment (section 6.3). Then those that name no home, less what the seller's other homes still need of them. A fee is paid before
-- the home is added, so a payment is only kept for homes that were added after it.
CREATE OR REPLACE FUNCTION public.kept_share_payments(_property_id uuid)
RETURNS TABLE (payment_id uuid, fees integer, place bigint) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH p AS (SELECT * FROM public.properties WHERE id = _property_id),
  others AS (
    SELECT q.created_at, greatest(0, public.kept_shares(q.exit_type::text, q.retained_shares::integer) - 1 - public.home_fees_paid(q.id)) AS needed
      FROM public.properties q JOIN p ON q.seller_id = p.seller_id AND q.id <> p.id),
  loose AS (
    SELECT e.id, (e.amount_cents / 257000)::integer AS fees, e.created_at, sum(e.amount_cents / 257000) OVER (ORDER BY e.created_at DESC, e.id) AS so_far, sum(e.amount_cents / 257000) OVER () AS total
      FROM public.enrollment_payments e JOIN p ON e.seller_id = p.seller_id WHERE e.status = 'paid' AND e.property_id IS NULL),
  usable AS (
    SELECT e.id, (e.amount_cents / 257000)::integer AS fees, 0 AS kind, e.created_at
      FROM public.enrollment_payments e JOIN p ON e.seller_id = p.seller_id JOIN public.properties o ON o.id = e.property_id
     WHERE e.status = 'paid' AND o.id <> p.id AND public.listing_ended_unsold(o.status::text) AND e.created_at + interval '12 months' > now()
       AND public.home_key(o.address, o.city, o.state, o.zip) = public.home_key(p.address, p.city, p.state, p.zip)
    UNION ALL
    -- The oldest are left for the other homes.
    SELECT l.id, l.fees, 1, l.created_at FROM loose l
     WHERE l.so_far <= l.total - (SELECT COALESCE(sum(o.needed), 0) FROM others o WHERE o.created_at >= l.created_at))
  SELECT id, fees, row_number() OVER (ORDER BY kind, created_at, id) FROM usable;
$$;

-- How many share fees are still to pay for this home, if the seller keeps _kept shares of it.
CREATE OR REPLACE FUNCTION public.kept_share_fees_due(_property_id uuid, _kept integer DEFAULT NULL)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT greatest(0, COALESCE(_kept, public.kept_shares(p.exit_type::text, p.retained_shares::integer)) - 1 - public.home_fees_paid(p.id)
           - COALESCE((SELECT sum(fees) FROM public.kept_share_payments(p.id)), 0))::integer
    FROM public.properties p WHERE p.id = _property_id;
$$;

-- Ties the payments to the home they pay for, so none is counted twice. True when everything is paid; when something is missing nothing is tied.
CREATE OR REPLACE FUNCTION public.claim_kept_share_fees(_property_id uuid, _kept integer DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _p public.properties;
  _need integer;
  _pay record;
  _from uuid;
BEGIN
  SELECT * INTO _p FROM public.properties WHERE id = _property_id;
  IF NOT FOUND THEN RETURN false; END IF;
  -- One home at a time for each seller.
  PERFORM 1 FROM public.sellers WHERE id = _p.seller_id FOR UPDATE;
  IF public.kept_share_fees_due(_property_id, _kept) > 0 THEN RETURN false; END IF;
  _need := COALESCE(_kept, public.kept_shares(_p.exit_type::text, _p.retained_shares::integer)) - 1 - public.home_fees_paid(_property_id);
  FOR _pay IN SELECT * FROM public.kept_share_payments(_property_id) ORDER BY place LOOP
    EXIT WHEN _need <= 0;
    SELECT property_id INTO _from FROM public.enrollment_payments WHERE id = _pay.payment_id;
    UPDATE public.enrollment_payments SET property_id = _property_id WHERE id = _pay.payment_id;
    INSERT INTO public.audit_log (actor_id, actor_type, action_type, entity_type, entity_id, metadata)
      VALUES (_p.seller_id, 'system', 'payment.kept_share_fee_applied', 'property', _property_id::text, jsonb_build_object('payment_id', _pay.payment_id, 'from_property_id', _from));
    _need := _need - _pay.fees;
  END LOOP;
  RETURN true;
END;
$$;

-- The same rules as before for a change after signing, now with the fee that belongs to this home.
CREATE OR REPLACE FUNCTION public.check_listing_election(_p public.properties, _exit_type text, _retained integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF _p.hard_locked IS TRUE OR _p.listing_status::text <> 'forming' OR EXISTS (SELECT 1 FROM public.pod_reservations r WHERE r.property_id = _p.id) THEN
    RAISE EXCEPTION 'A buyer has reserved a share, so the exit type and the kept shares can no longer be changed.' USING ERRCODE = 'check_violation';
  END IF;
  IF _p.listing_agent_id IS NULL OR _p.listing_agent_engagement_status IS DISTINCT FROM 'accepted' THEN
    RAISE EXCEPTION 'Your Listing Agent has to accept the engagement first: they confirm this change.' USING ERRCODE = 'check_violation';
  END IF;
  IF _exit_type = 'hybrid_exit' AND _retained = 2 AND public.kept_shares(_p.exit_type::text, _p.retained_shares::integer) < 2 AND NOT public.claim_kept_share_fees(_p.id, 2) THEN
    RAISE EXCEPTION 'Keeping a second share needs the Platform Enrollment Fee. Pay it first, then ask for this change.' USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 2. The vetting record of a seller who keeps shares
-- ---------------------------------------------------------------------------------------------------------
-- A row in buyer_accounts with intent 'seller_vetting'. Its auth_user_id is not a login, so nothing takes the seller for a buyer.
ALTER TABLE public.sellers ADD COLUMN IF NOT EXISTS vetting_account_id uuid REFERENCES public.buyer_accounts(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS sellers_vetting_account_once ON public.sellers (vetting_account_id) WHERE vetting_account_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.seller_identity_checked(_account uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.account_members m WHERE m.buyer_account_id = _account AND m.id_document_url IS NOT NULL);
$$;

CREATE OR REPLACE FUNCTION public.sellers_vetting_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF public.is_platform_writer() OR public.has_role(auth.uid(), 'admin') THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.vetting_account_id IS NOT NULL THEN RAISE EXCEPTION 'Only divieight can set this.' USING ERRCODE = 'insufficient_privilege'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.vetting_account_id IS DISTINCT FROM OLD.vetting_account_id THEN RAISE EXCEPTION 'Only divieight can set this.' USING ERRCODE = 'insufficient_privilege'; END IF;
  -- The person who was vetted is the person who sells.
  IF OLD.vetting_account_id IS NOT NULL AND public.seller_identity_checked(OLD.vetting_account_id) AND (NEW.full_name, NEW.address, NEW.date_of_birth) IS DISTINCT FROM (OLD.full_name, OLD.address, OLD.date_of_birth) THEN
    RAISE EXCEPTION 'Your identity is already checked. Contact divieight to change your name, address or date of birth.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS sellers_vetting_guard ON public.sellers;
CREATE TRIGGER sellers_vetting_guard BEFORE INSERT OR UPDATE ON public.sellers FOR EACH ROW EXECUTE FUNCTION public.sellers_vetting_guard();

CREATE OR REPLACE FUNCTION public.seller_vetting_is_not_a_buyer()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_TABLE_NAME = 'buyer_accounts' THEN
    IF NEW.intent = 'seller_vetting' AND NEW.golden_ticket_issued IS TRUE THEN
      RAISE EXCEPTION 'A seller''s vetting record never gets a Golden Ticket.' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM public.buyer_accounts b WHERE b.id = NEW.buyer_account_id AND b.intent = 'seller_vetting') THEN
    RAISE EXCEPTION 'A seller''s vetting record can''t reserve a share.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS seller_vetting_is_not_a_buyer ON public.buyer_accounts;
CREATE TRIGGER seller_vetting_is_not_a_buyer BEFORE INSERT OR UPDATE OF intent, golden_ticket_issued ON public.buyer_accounts FOR EACH ROW EXECUTE FUNCTION public.seller_vetting_is_not_a_buyer();
DROP TRIGGER IF EXISTS seller_vetting_is_not_a_buyer ON public.pod_reservations;
CREATE TRIGGER seller_vetting_is_not_a_buyer BEFORE INSERT OR UPDATE OF buyer_account_id ON public.pod_reservations FOR EACH ROW EXECUTE FUNCTION public.seller_vetting_is_not_a_buyer();

-- What a future co-owner has read and accepted (Terms section 7). Written once by the server, never changed.
CREATE TABLE IF NOT EXISTS public.seller_owner_acknowledgments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id uuid NOT NULL REFERENCES public.sellers(id) ON DELETE CASCADE,
  topic text NOT NULL CHECK (topic IN ('operating_agreement', 'holding_period', 'resale_terms', 'use_schedule')),
  text_version text NOT NULL,
  text_hash text NOT NULL,
  text_shown text NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  ip text,
  user_agent text,
  UNIQUE (seller_id, topic, text_version)
);
ALTER TABLE public.seller_owner_acknowledgments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.seller_owner_acknowledgments FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.seller_owner_acknowledgments TO service_role;
-- Read and written through the server only. No policy: a browser has no direct access.
DO $$ BEGIN
  IF to_regprocedure('public.audit_row_change()') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS audit_row_change_seller_owner_acknowledgments ON public.seller_owner_acknowledgments;
    CREATE TRIGGER audit_row_change_seller_owner_acknowledgments AFTER INSERT OR UPDATE OR DELETE ON public.seller_owner_acknowledgments
      FOR EACH ROW EXECUTE FUNCTION public.audit_row_change('false', 'id', 'topic,seller_id');
  END IF;
END $$;

-- ---------------------------------------------------------------------------------------------------------
-- 3. Vetting before publication
-- ---------------------------------------------------------------------------------------------------------
-- What is still open for this seller (the same list as vettingSteps() in src/lib/seller-vetting.server.ts).
CREATE OR REPLACE FUNCTION public.seller_vetting_open(_seller_id uuid)
RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH s AS (SELECT * FROM public.sellers WHERE id = _seller_id),
  a AS (SELECT b.* FROM public.buyer_accounts b JOIN s ON b.id = s.vetting_account_id WHERE b.intent = 'seller_vetting'),
  m AS (SELECT m.* FROM public.account_members m JOIN a ON a.id = m.buyer_account_id WHERE m.role = 'primary' AND m.status = 'active' LIMIT 1),
  steps(step, done) AS (VALUES
    ('identity', EXISTS (SELECT 1 FROM m JOIN s ON lower(btrim(m.full_name)) = lower(btrim(s.full_name)) WHERE m.id_document_url IS NOT NULL AND m.date_of_birth IS NOT NULL)),
    ('selfie', (SELECT l.status::text FROM public.member_liveness_checks l JOIN m ON m.id = l.account_member_id ORDER BY l.created_at DESC LIMIT 1) = 'passed'),
    ('eligibility', (SELECT r.result::text FROM public.eligibility_results r JOIN m ON m.id = r.account_member_id
        JOIN public.eligibility_declarations d ON d.id = r.declaration_id AND d.status = 'complete' ORDER BY r.determined_at DESC LIMIT 1) = 'eligible'),
    ('w9', EXISTS (SELECT 1 FROM public.seller_w9 w WHERE w.seller_id = _seller_id)),
    ('bank_check', EXISTS (SELECT 1 FROM a WHERE a.liquidity_verified IS TRUE OR a.liquidity_status = 'manually_approved')),
    ('hold_harmless', EXISTS (SELECT 1 FROM public.signed_documents d JOIN a ON a.id = d.buyer_account_id WHERE d.document_type = 'HOLD_HARMLESS')),
    ('owner_terms', (SELECT count(DISTINCT k.topic) FROM public.seller_owner_acknowledgments k WHERE k.seller_id = _seller_id) = 4))
  SELECT COALESCE(array_agg(step) FILTER (WHERE done IS NOT TRUE), '{}') FROM steps;
$$;

CREATE OR REPLACE FUNCTION public.properties_seller_vetting()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _kept integer := public.kept_shares(NEW.exit_type::text, NEW.retained_shares::integer);
BEGIN
  IF NEW.status::text <> 'listed' OR _kept = 0 OR (TG_OP = 'UPDATE' AND OLD.status::text = 'listed') THEN RETURN NEW; END IF;
  IF cardinality(public.seller_vetting_open(NEW.seller_id)) > 0 THEN
    RAISE EXCEPTION 'Seller vetting is not complete. A listing whose seller keeps shares is published after it.' USING ERRCODE = 'check_violation';
  END IF;
  IF _kept >= 2 AND NOT public.claim_kept_share_fees(NEW.id) THEN
    RAISE EXCEPTION 'The Platform Enrollment Fee for the kept shares is not paid.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS properties_seller_vetting ON public.properties;
CREATE TRIGGER properties_seller_vetting BEFORE INSERT OR UPDATE ON public.properties FOR EACH ROW EXECUTE FUNCTION public.properties_seller_vetting();

-- ---------------------------------------------------------------------------------------------------------
-- 4. No third share (Operating Agreement 6.h)
-- ---------------------------------------------------------------------------------------------------------
-- What an owner holds in a home, with the purchases of theirs that are waiting to close.
CREATE OR REPLACE FUNCTION public.owner_shares(_property_id uuid, _holder_key text, _except_sale uuid DEFAULT NULL)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT ((SELECT count(*) FROM public.cap_table_entries c WHERE c.property_id = _property_id
             AND CASE WHEN c.holder_type = 'retained_seller' THEN 'seller:' || c.seller_id::text ELSE c.buyer_account_id::text END = _holder_key)
        + (SELECT count(*) FROM public.resale_transactions t JOIN public.resale_listings l ON l.id = t.listing_id
            WHERE l.property_id = _property_id AND t.buyer_holder_key = _holder_key AND t.status = 'pending_closing' AND t.id IS DISTINCT FROM _except_sale))::integer;
$$;

CREATE OR REPLACE FUNCTION public.resale_two_share_limit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _property uuid;
  _key text;
  _sale uuid;
BEGIN
  IF TG_TABLE_NAME = 'resale_transactions' THEN
    IF NEW.status <> 'pending_closing' THEN RETURN NEW; END IF;
    _key := NEW.buyer_holder_key;
    _sale := NEW.id;
  ELSE
    IF NEW.status <> 'active' OR (TG_OP = 'UPDATE' AND OLD.status = 'active') THEN RETURN NEW; END IF;
    _key := NEW.holder_key;
  END IF;
  SELECT property_id INTO _property FROM public.resale_listings WHERE id = NEW.listing_id;
  -- One purchase at a time for each home, so two sales can't both see one share.
  PERFORM 1 FROM public.properties WHERE id = _property FOR UPDATE;
  IF public.owner_shares(_property, _key, _sale) >= 2 THEN
    RAISE EXCEPTION 'HOLDING_LIMIT: an owner can hold at most two shares of a home.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS resale_two_share_limit ON public.resale_transactions;
CREATE TRIGGER resale_two_share_limit BEFORE INSERT OR UPDATE OF status, buyer_holder_key ON public.resale_transactions FOR EACH ROW EXECUTE FUNCTION public.resale_two_share_limit();
DROP TRIGGER IF EXISTS resale_two_share_limit ON public.resale_rofr_elections;
CREATE TRIGGER resale_two_share_limit BEFORE INSERT OR UPDATE OF status, holder_key ON public.resale_rofr_elections FOR EACH ROW EXECUTE FUNCTION public.resale_two_share_limit();

-- The last word: a share never moves to an owner who already has two. The first cap table of a home is not a move, so a seller who keeps more than two closes as signed.
CREATE OR REPLACE FUNCTION public.cap_table_two_share_limit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF (NEW.buyer_account_id, NEW.seller_id) IS NOT DISTINCT FROM (OLD.buyer_account_id, OLD.seller_id) THEN RETURN NEW; END IF;
  IF (SELECT count(*) FROM public.cap_table_entries c WHERE c.property_id = NEW.property_id AND c.id <> NEW.id
        AND (c.buyer_account_id = NEW.buyer_account_id OR c.seller_id = NEW.seller_id)) >= 2 THEN
    RAISE EXCEPTION 'HOLDING_LIMIT: an owner can hold at most two shares of a home.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS cap_table_two_share_limit ON public.cap_table_entries;
CREATE TRIGGER cap_table_two_share_limit BEFORE UPDATE OF buyer_account_id, seller_id ON public.cap_table_entries FOR EACH ROW EXECUTE FUNCTION public.cap_table_two_share_limit();

CREATE OR REPLACE FUNCTION public.reservation_two_share_limit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status::text <> 'reserved' OR (TG_OP = 'UPDATE' AND OLD.status::text = 'reserved' AND NEW.shares_reserved <= OLD.shares_reserved AND NEW.buyer_account_id = OLD.buyer_account_id) THEN RETURN NEW; END IF;
  IF NEW.shares_reserved > 2 THEN
    RAISE EXCEPTION 'HOLDING_LIMIT: an owner can hold at most two shares of a home.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS reservation_two_share_limit ON public.pod_reservations;
CREATE TRIGGER reservation_two_share_limit BEFORE INSERT OR UPDATE OF status, shares_reserved, buyer_account_id ON public.pod_reservations FOR EACH ROW EXECUTE FUNCTION public.reservation_two_share_limit();

REVOKE ALL ON FUNCTION public.home_fees_paid(uuid), public.kept_share_payments(uuid), public.kept_share_fees_due(uuid, integer), public.claim_kept_share_fees(uuid, integer), public.check_listing_election(public.properties, text, integer), public.seller_vetting_open(uuid),
  public.owner_shares(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kept_share_fees_due(uuid, integer), public.claim_kept_share_fees(uuid, integer), public.seller_vetting_open(uuid) TO service_role;

NOTIFY pgrst, 'reload schema';

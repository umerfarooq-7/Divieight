-- Client change C3: nobody holds more than two shares of a home, and a seller who keeps shares is vetted like a buyer before the listing is published.
-- (Listing Agreement Revision 5, sections 6 and 13; PRA section 3; Terms section 7; Operating Agreement 6.h.)
-- Run in the Supabase SQL editor AFTER listing-agreement-rev5.sql, resale-completion.sql, protect-buyer-status.sql, seller-w9.sql, vetting-order.sql and
-- consent-package.sql. Safe to run again.
--
--   1. A seller who keeps shares keeps one or two. Checked on every new listing and on every change. Listings that keep more today stay as they are.
--   2. The fee for the second share: recorded by the server only, tied to one home, and good for 12 months if that home's listing ends without a closing.
--   3. Vetting of a seller who keeps shares. It uses the buyers' own tables: the seller gets a vetting record there, which is never a buyer and can never
--      reserve a share or get a Golden Ticket.
--   4. A listing with kept shares is not published before that vetting is complete.
--   5. No owner reaches a third share by a reservation, a resale or the right of first refusal.
--
-- Nothing signed, paid or logged is changed or deleted.

-- ---------------------------------------------------------------------------------------------------------
-- 1. One or two kept shares
-- ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.kept_shares_limit()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.exit_type::text IS DISTINCT FROM 'hybrid_exit' THEN RETURN NEW; END IF;
  -- A row that keeps more than two from before is not touched by a change to something else.
  IF TG_OP = 'UPDATE' AND NEW.exit_type::text IS NOT DISTINCT FROM OLD.exit_type::text AND NEW.retained_shares IS NOT DISTINCT FROM OLD.retained_shares THEN RETURN NEW; END IF;
  IF COALESCE(NEW.retained_shares, 0) NOT BETWEEN 1 AND 2 THEN
    RAISE EXCEPTION 'In a Hybrid Exit you keep one or two shares.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS kept_shares_limit ON public.sellers;
CREATE TRIGGER kept_shares_limit BEFORE INSERT OR UPDATE OF exit_type, retained_shares ON public.sellers FOR EACH ROW EXECUTE FUNCTION public.kept_shares_limit();
DROP TRIGGER IF EXISTS kept_shares_limit ON public.properties;
CREATE TRIGGER kept_shares_limit BEFORE INSERT OR UPDATE OF exit_type, retained_shares ON public.properties FOR EACH ROW EXECUTE FUNCTION public.kept_shares_limit();

-- ---------------------------------------------------------------------------------------------------------
-- 2. The fee for the second share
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

-- The paid fee that covers the second share of this home, or null. A fee covers the home it is recorded for. One that has no home yet covers the next home the
-- seller keeps two shares of. One whose listing ended without a closing covers the same home again for 12 months from the payment (section 6.3).
CREATE OR REPLACE FUNCTION public.second_share_fee(_property_id uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT e.id
    FROM public.properties p
    JOIN public.enrollment_payments e ON e.seller_id = p.seller_id AND e.status = 'paid'
    LEFT JOIN public.properties o ON o.id = e.property_id
   WHERE p.id = _property_id
     AND (e.property_id = p.id
       OR (e.property_id IS NULL
           -- Payments from before this file name no home. As many of them are taken as there are other homes with two kept shares and no payment of their own.
           AND (SELECT count(*) FROM public.enrollment_payments f WHERE f.seller_id = p.seller_id AND f.status = 'paid' AND f.property_id IS NULL)
             > (SELECT count(*) FROM public.properties q WHERE q.seller_id = p.seller_id AND q.id <> p.id AND public.kept_shares(q.exit_type::text, q.retained_shares::integer) >= 2
                  AND NOT EXISTS (SELECT 1 FROM public.enrollment_payments g WHERE g.property_id = q.id AND g.status = 'paid')))
       OR (o.id IS NOT NULL AND public.listing_ended_unsold(o.status::text) AND e.created_at + interval '12 months' > now()
           AND public.home_key(o.address, o.city, o.state, o.zip) = public.home_key(p.address, p.city, p.state, p.zip)))
   ORDER BY (e.property_id = p.id) DESC NULLS LAST, (e.property_id IS NOT NULL) DESC, e.created_at
   LIMIT 1;
$$;

-- Ties the fee to the home it pays for, so it is never counted twice. Returns the payment, or null when none is on file.
CREATE OR REPLACE FUNCTION public.claim_second_share_fee(_property_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _seller uuid;
  _fee uuid;
  _from uuid;
BEGIN
  SELECT seller_id INTO _seller FROM public.properties WHERE id = _property_id;
  -- One home at a time for each seller.
  PERFORM 1 FROM public.sellers WHERE id = _seller FOR UPDATE;
  _fee := public.second_share_fee(_property_id);
  IF _fee IS NULL THEN RETURN NULL; END IF;
  SELECT property_id INTO _from FROM public.enrollment_payments WHERE id = _fee;
  IF _from IS DISTINCT FROM _property_id THEN
    UPDATE public.enrollment_payments SET property_id = _property_id WHERE id = _fee;
    INSERT INTO public.audit_log (actor_id, actor_type, action_type, entity_type, entity_id, metadata)
      VALUES (_seller, 'system', 'payment.second_share_fee_applied', 'property', _property_id::text, jsonb_build_object('payment_id', _fee, 'from_property_id', _from));
  END IF;
  RETURN _fee;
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
  IF _exit_type = 'hybrid_exit' AND _retained = 2 AND public.kept_shares(_p.exit_type::text, _p.retained_shares::integer) < 2 AND public.claim_second_share_fee(_p.id) IS NULL THEN
    RAISE EXCEPTION 'Keeping a second share needs the Platform Enrollment Fee. Pay it first, then ask for this change.' USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 3. The vetting record of a seller who keeps shares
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
-- 4. Vetting before publication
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
  IF _kept >= 2 AND public.claim_second_share_fee(NEW.id) IS NULL THEN
    RAISE EXCEPTION 'The Platform Enrollment Fee for the second kept share is not paid.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS properties_seller_vetting ON public.properties;
CREATE TRIGGER properties_seller_vetting BEFORE INSERT OR UPDATE ON public.properties FOR EACH ROW EXECUTE FUNCTION public.properties_seller_vetting();

-- ---------------------------------------------------------------------------------------------------------
-- 5. No third share (Operating Agreement 6.h)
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

-- The last word: a share never moves to an owner who already has two. The first cap table of a home is not a move, so an older listing with more kept shares closes as signed.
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

REVOKE ALL ON FUNCTION public.second_share_fee(uuid), public.claim_second_share_fee(uuid), public.check_listing_election(public.properties, text, integer), public.seller_vetting_open(uuid),
  public.owner_shares(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.second_share_fee(uuid), public.claim_second_share_fee(uuid), public.seller_vetting_open(uuid) TO service_role;

NOTIFY pgrst, 'reload schema';

-- ---------------------------------------------------------------------------------------------------------
-- 6. For you to read: listings that keep more than two shares today. Nothing about them was changed.
-- ---------------------------------------------------------------------------------------------------------
SELECT p.id, p.address, p.city, p.state, p.status, p.retained_shares AS kept_shares,
       EXISTS (SELECT 1 FROM public.enrollment_payments e WHERE e.seller_id = p.seller_id AND e.status = 'paid') AS seller_paid_a_fee
  FROM public.properties p WHERE public.kept_shares(p.exit_type::text, p.retained_shares::integer) > 2 ORDER BY p.created_at;

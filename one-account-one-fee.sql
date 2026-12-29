-- One Buyer Account, one fee, one vote. Two people on an account may each have a login of their own; both logins reach the SAME account.
--
-- Run once in the Supabase SQL editor, LAST: after account-members.sql, co-buyer-members.sql, property-agent.sql, votes.sql, expenses.sql, distributions.sql,
-- capital-accounts.sql, str-treatment.sql, monthly-statements.sql, reservation-guard.sql and protect-buyer-status.sql, and once the new version of the site
-- is live. Safe to re-run. If one of those files is ever run again, run this one again after it.
--
-- What it changes:
--  * a second person's own login reads the account's homes, shares, payments, statements and saved homes, the same as the account holder's
--  * each person's private steps (W-9, declaration, screening, results, signatures) are read only by that person. Someone who shares the account
--    holder's login, as older accounts do, is still read through that login
--  * the browser can no longer add a second person or write an enrollment payment. Only divieight's server does
-- Nothing already paid, signed or logged is changed or deleted.

-- ---------------------------------------------------------------------------------------------------------
-- 1. An older shared login that was invited to split: the shared login keeps working until the second person joins
-- ---------------------------------------------------------------------------------------------------------
ALTER TABLE public.account_members ADD COLUMN IF NOT EXISTS shared_login_until_joined boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.account_members_login_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF public.is_platform_writer() THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.auth_user_id IS NOT NULL OR NEW.invite_token_hash IS NOT NULL OR NEW.joined_at IS NOT NULL OR NEW.enrollment_paid_at IS NOT NULL OR NEW.shared_login_until_joined THEN
      RAISE EXCEPTION 'A member''s login can only be set up by divieight.' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id
     OR NEW.invite_token_hash IS DISTINCT FROM OLD.invite_token_hash
     OR NEW.invited_at IS DISTINCT FROM OLD.invited_at
     OR NEW.joined_at IS DISTINCT FROM OLD.joined_at
     OR NEW.enrollment_paid_at IS DISTINCT FROM OLD.enrollment_paid_at
     OR NEW.shared_login_until_joined IS DISTINCT FROM OLD.shared_login_until_joined THEN
    RAISE EXCEPTION 'A member''s login can only be changed by divieight.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 2. Which logins belong to an account
-- ---------------------------------------------------------------------------------------------------------
-- The account holder's login, or the own login of an active member.
CREATE OR REPLACE FUNCTION public.login_on_account(_user uuid, _account uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT _user IS NOT NULL AND _account IS NOT NULL AND (
    EXISTS (SELECT 1 FROM public.buyer_accounts b WHERE b.id = _account AND b.auth_user_id = _user)
    OR EXISTS (SELECT 1 FROM public.account_members m WHERE m.buyer_account_id = _account AND m.auth_user_id = _user AND m.status = 'active')
  );
$$;

CREATE OR REPLACE FUNCTION public.is_my_buyer_account(_account uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.login_on_account(auth.uid(), _account);
$$;

-- One person's private records: that person's own login, or the account holder's login when the person has none of their own.
CREATE OR REPLACE FUNCTION public.may_read_member_records(_member uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.account_members m
    WHERE m.id = _member AND auth.uid() IS NOT NULL AND (
      (m.auth_user_id = auth.uid() AND m.status = 'active')
      OR (m.auth_user_id IS NULL AND EXISTS (SELECT 1 FROM public.buyer_accounts b WHERE b.id = m.buyer_account_id AND b.auth_user_id = auth.uid()))
    )
  );
$$;

-- Whether an account this login belongs to has its Golden Ticket.
CREATE OR REPLACE FUNCTION public.my_account_has_golden_ticket()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.buyer_accounts b WHERE b.golden_ticket_issued = true AND public.login_on_account(auth.uid(), b.id));
$$;
REVOKE ALL ON FUNCTION public.my_account_has_golden_ticket() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.my_account_has_golden_ticket() TO authenticated, service_role;

-- login_on_account answers about anybody, so only the server and the functions below use it. The other two only answer about the caller.
REVOKE ALL ON FUNCTION public.login_on_account(uuid, uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.login_on_account(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.is_my_buyer_account(uuid) FROM public, anon;
REVOKE ALL ON FUNCTION public.may_read_member_records(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.is_my_buyer_account(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.may_read_member_records(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------
-- 3. The checks that asked "is this the account holder's login?" now ask "is this a login of the account?"
-- ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_own_holder_key(_user uuid, _holder_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT _user IS NOT NULL AND (
    _holder_key = 'seller:' || _user::text
    OR EXISTS (SELECT 1 FROM public.buyer_accounts b WHERE b.id::text = _holder_key AND public.login_on_account(_user, b.id))
  );
$$;

CREATE OR REPLACE FUNCTION public.is_my_holder_key(_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT _key = 'seller:' || auth.uid()::text
      OR EXISTS (SELECT 1 FROM public.buyer_accounts b WHERE b.id::text = _key AND public.login_on_account(auth.uid(), b.id));
$$;

CREATE OR REPLACE FUNCTION public.owned_share_count(_user uuid, _property uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT count(*)::integer
  FROM public.cap_table_entries c
  WHERE c.property_id = _property
    AND (_user = auth.uid() OR auth.role() = 'service_role' OR public.has_role(auth.uid(), 'admin'))
    AND (
      (c.holder_type = 'buyer_account' AND public.login_on_account(_user, c.buyer_account_id))
      OR (c.holder_type = 'retained_seller' AND c.seller_id = _user)
    );
$$;

CREATE OR REPLACE FUNCTION public.capital_member_key(_property uuid, _user uuid)
RETURNS uuid LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT COALESCE(
    (SELECT b.id FROM public.buyer_accounts b WHERE public.login_on_account(_user, b.id)
       AND EXISTS (SELECT 1 FROM public.cap_table_entries c WHERE c.property_id = _property AND c.buyer_account_id = b.id) LIMIT 1),
    (SELECT c.seller_id FROM public.cap_table_entries c WHERE c.property_id = _property AND c.seller_id = _user LIMIT 1));
$$;

DO $do$ BEGIN
  -- Only where property-scope.sql / property-agent.sql set it up.
  IF to_regprocedure('public.user_has_property_access(uuid, uuid)') IS NULL THEN RETURN; END IF;
  EXECUTE $fn$
CREATE OR REPLACE FUNCTION public.user_has_property_access(_user uuid, _property uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT _user IS NOT NULL AND _property IS NOT NULL AND (
    public.has_role(_user, 'admin')
    OR EXISTS (SELECT 1 FROM public.properties p WHERE p.id = _property AND p.seller_id = _user)
    OR EXISTS (
      SELECT 1 FROM public.buyer_accounts b
      WHERE public.login_on_account(_user, b.id)
        AND (
          EXISTS (SELECT 1 FROM public.pod_reservations r WHERE r.buyer_account_id = b.id AND r.property_id = _property)
          OR EXISTS (SELECT 1 FROM public.cap_table_entries c WHERE c.buyer_account_id = b.id AND c.property_id = _property)
        )
    )
    OR EXISTS (
      SELECT 1 FROM public.agents a
      WHERE a.auth_user_id = _user
        AND (
          EXISTS (
            SELECT 1 FROM public.pod_reservations r
            WHERE r.property_id = _property AND r.status = 'reserved'
              AND public.effective_resident_agent(r.buyer_account_id, _property) = a.id
          )
          OR EXISTS (
            SELECT 1 FROM public.pods pd
            WHERE pd.property_id = _property AND pd.heavy_lifting_agent_id = a.id AND pd.hla_status = 'accepted'
          )
          OR EXISTS (SELECT 1 FROM public.properties p WHERE p.id = _property AND p.listing_agent_id = a.id)
        )
    )
  );
$$
  $fn$;
END $do$;

CREATE OR REPLACE FUNCTION public.save_payout_method(_holder_key text, _token text, _last4 text, _bank_name text, _actor uuid, _meta jsonb DEFAULT '{}'::jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  new_id uuid;
BEGIN
  -- The holder is the person asking: their own buyer account, or themselves as a retained seller.
  IF _actor IS NULL OR NOT (
       (_holder_key = 'seller:' || _actor::text)
    OR EXISTS (SELECT 1 FROM public.buyer_accounts b WHERE b.id::text = _holder_key AND public.login_on_account(_actor, b.id))) THEN
    RAISE EXCEPTION 'You can only set your own payout method.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE public.member_payout_methods SET status = 'removed', removed_at = now() WHERE holder_key = _holder_key AND status = 'active';
  INSERT INTO public.member_payout_methods (holder_key, created_by, bank_name, token, last4) VALUES (_holder_key, _actor, NULLIF(btrim(_bank_name), ''), _token, _last4) RETURNING id INTO new_id;
  PERFORM public.distribution_audit(_actor, 'distribution.payout_method_saved', new_id, jsonb_build_object('holder_key', _holder_key, 'last4', _last4, 'ip_address', _meta->>'ip_address', 'user_agent', _meta->>'user_agent'));
  RETURN new_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.remove_payout_method(_holder_key text, _actor uuid, _meta jsonb DEFAULT '{}'::jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  m uuid;
BEGIN
  IF _actor IS NULL OR NOT (
       (_holder_key = 'seller:' || _actor::text)
    OR EXISTS (SELECT 1 FROM public.buyer_accounts b WHERE b.id::text = _holder_key AND public.login_on_account(_actor, b.id))) THEN
    RAISE EXCEPTION 'You can only change your own payout method.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE public.member_payout_methods SET status = 'removed', removed_at = now() WHERE holder_key = _holder_key AND status = 'active' RETURNING id INTO m;
  IF m IS NOT NULL THEN
    PERFORM public.distribution_audit(_actor, 'distribution.payout_method_removed', m, jsonb_build_object('holder_key', _holder_key, 'ip_address', _meta->>'ip_address', 'user_agent', _meta->>'user_agent'));
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 4. What belongs to the whole account: read by both logins
-- ---------------------------------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Admins and holders read cap table" ON public.cap_table_entries;
CREATE POLICY "Admins and holders read cap table" ON public.cap_table_entries FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.is_my_buyer_account(cap_table_entries.buyer_account_id) OR seller_id = auth.uid());

DROP POLICY IF EXISTS "Buyers can view their own reservations" ON public.pod_reservations;
CREATE POLICY "Buyers can view their own reservations" ON public.pod_reservations FOR SELECT TO authenticated
  USING (public.is_my_buyer_account(pod_reservations.buyer_account_id));

DROP POLICY IF EXISTS "buyer reads own diligence acks" ON public.due_diligence_acknowledgments;
CREATE POLICY "buyer reads own diligence acks" ON public.due_diligence_acknowledgments FOR SELECT TO authenticated
  USING (public.is_my_buyer_account(due_diligence_acknowledgments.buyer_account_id));

DROP POLICY IF EXISTS "Buyers read the shares they bought with a co-buyer" ON public.reservation_co_members;
CREATE POLICY "Buyers read the shares they bought with a co-buyer" ON public.reservation_co_members FOR SELECT TO authenticated
  USING (public.is_my_buyer_account(reservation_co_members.buyer_account_id));

DROP POLICY IF EXISTS "Buyers can view their own saved properties" ON public.wishlist;
CREATE POLICY "Buyers can view their own saved properties" ON public.wishlist FOR SELECT TO authenticated
  USING (public.is_my_buyer_account(wishlist.buyer_account_id));

DROP POLICY IF EXISTS "Buyers can save properties" ON public.wishlist;
CREATE POLICY "Buyers can save properties" ON public.wishlist FOR INSERT TO authenticated
  WITH CHECK (public.is_my_buyer_account(wishlist.buyer_account_id));

DROP POLICY IF EXISTS "Buyers can remove their saved properties" ON public.wishlist;
CREATE POLICY "Buyers can remove their saved properties" ON public.wishlist FOR DELETE TO authenticated
  USING (public.is_my_buyer_account(wishlist.buyer_account_id));

DROP POLICY IF EXISTS "Golden ticket buyers read property documents" ON public.property_documents;
CREATE POLICY "Golden ticket buyers read property documents" ON public.property_documents FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.properties p WHERE p.id = property_documents.property_id AND p.status = 'listed') AND public.my_account_has_golden_ticket());

DO $do$ BEGIN
  IF to_regclass('public.distribution_payments') IS NULL THEN RETURN; END IF;
  DROP POLICY IF EXISTS "managers and the payee read payments" ON public.distribution_payments;
  CREATE POLICY "managers and the payee read payments" ON public.distribution_payments FOR SELECT TO authenticated
    USING (public.has_role(auth.uid(), 'admin') OR (public.is_property_owner(auth.uid(), property_id) AND public.is_own_holder_key(auth.uid(), holder_key)));
END $do$;

DO $do$ BEGIN
  IF to_regclass('public.owner_str_records') IS NULL THEN RETURN; END IF;
  DROP POLICY IF EXISTS "an owner reads their own STR records" ON public.owner_str_records;
  CREATE POLICY "an owner reads their own STR records" ON public.owner_str_records FOR SELECT TO authenticated
    USING (public.is_property_owner(auth.uid(), property_id) AND (member_key = auth.uid() OR public.is_my_buyer_account(member_key)));
END $do$;

DO $do$ BEGIN
  IF to_regclass('public.capital_account_ledger') IS NULL THEN RETURN; END IF;
  DROP POLICY IF EXISTS "manager and the member read the capital ledger" ON public.capital_account_ledger;
  CREATE POLICY "manager and the member read the capital ledger" ON public.capital_account_ledger FOR SELECT TO authenticated
    USING (public.has_role(auth.uid(), 'admin') OR member_key = auth.uid() OR public.is_my_buyer_account(member_key));
END $do$;

DO $do$ BEGIN
  IF to_regclass('public.monthly_statements') IS NULL THEN RETURN; END IF;
  DROP POLICY IF EXISTS "manager and the member read statements" ON public.monthly_statements;
  CREATE POLICY "manager and the member read statements" ON public.monthly_statements FOR SELECT TO authenticated
    USING (public.has_role(auth.uid(), 'admin') OR (status IN ('issued', 'superseded') AND public.is_property_owner(auth.uid(), property_id) AND (member_key = auth.uid() OR public.is_my_buyer_account(member_key))));
END $do$;

-- ---------------------------------------------------------------------------------------------------------
-- 5. What belongs to one person: read by that person only
-- ---------------------------------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Buyers view their own account members" ON public.account_members;
CREATE POLICY "Buyers view their own account members" ON public.account_members FOR SELECT TO authenticated
  USING (public.may_read_member_records(id));

DROP POLICY IF EXISTS "Buyers can view their own signed documents" ON public.signed_documents;
CREATE POLICY "Buyers can view their own signed documents" ON public.signed_documents FOR SELECT TO authenticated
  USING (buyer_account_id IS NOT NULL AND CASE
    WHEN account_member_id IS NOT NULL THEN public.may_read_member_records(account_member_id)
    ELSE EXISTS (SELECT 1 FROM public.buyer_accounts b WHERE b.id = signed_documents.buyer_account_id AND b.auth_user_id = auth.uid()) END);

-- The advice notice is acknowledged by the person themself (or through the login they share).
DROP POLICY IF EXISTS "Buyers can create their own signed documents" ON public.signed_documents;
CREATE POLICY "Buyers can create their own signed documents" ON public.signed_documents FOR INSERT TO authenticated
  WITH CHECK (document_type = 'block_5_independent_advice' AND public.is_my_buyer_account(signed_documents.buyer_account_id) AND public.may_read_member_records(account_member_id));

DROP POLICY IF EXISTS "buyers and admins read adverse action notices" ON public.adverse_action_notices;
CREATE POLICY "buyers and admins read adverse action notices" ON public.adverse_action_notices FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.may_read_member_records(account_member_id));

DROP POLICY IF EXISTS "buyers and admins read charge_dispositions" ON public.charge_dispositions;
CREATE POLICY "buyers and admins read charge_dispositions" ON public.charge_dispositions FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.may_read_member_records(account_member_id));

DROP POLICY IF EXISTS "buyers and admins read declaration_untrue_findings" ON public.declaration_untrue_findings;
CREATE POLICY "buyers and admins read declaration_untrue_findings" ON public.declaration_untrue_findings FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.may_read_member_records(account_member_id));

DROP POLICY IF EXISTS "buyers and admins read eligibility declarations" ON public.eligibility_declarations;
CREATE POLICY "buyers and admins read eligibility declarations" ON public.eligibility_declarations FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.may_read_member_records(account_member_id));

DROP POLICY IF EXISTS "buyers and admins read eligibility acknowledgements" ON public.eligibility_page_acknowledgements;
CREATE POLICY "buyers and admins read eligibility acknowledgements" ON public.eligibility_page_acknowledgements FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.may_read_member_records(account_member_id));

DROP POLICY IF EXISTS "buyers and admins read eligibility_results" ON public.eligibility_results;
CREATE POLICY "buyers and admins read eligibility_results" ON public.eligibility_results FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.may_read_member_records(account_member_id));

DROP POLICY IF EXISTS "buyers and admins read kyo correction requests" ON public.kyo_correction_requests;
CREATE POLICY "buyers and admins read kyo correction requests" ON public.kyo_correction_requests FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.may_read_member_records(account_member_id));

DROP POLICY IF EXISTS "buyers and admins read member_block2_authorizations" ON public.member_block2_authorizations;
CREATE POLICY "buyers and admins read member_block2_authorizations" ON public.member_block2_authorizations FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.may_read_member_records(account_member_id));

DROP POLICY IF EXISTS "buyers and admins read liveness checks" ON public.member_liveness_checks;
CREATE POLICY "buyers and admins read liveness checks" ON public.member_liveness_checks FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.may_read_member_records(account_member_id));

DROP POLICY IF EXISTS "buyers and admins read member_plaid_consents" ON public.member_plaid_consents;
CREATE POLICY "buyers and admins read member_plaid_consents" ON public.member_plaid_consents FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.may_read_member_records(account_member_id));

DROP POLICY IF EXISTS "buyers and admins read member_sanctions_screenings" ON public.member_sanctions_screenings;
CREATE POLICY "buyers and admins read member_sanctions_screenings" ON public.member_sanctions_screenings FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.may_read_member_records(account_member_id));

DROP POLICY IF EXISTS "buyers and admins read member_w9" ON public.member_w9;
CREATE POLICY "buyers and admins read member_w9" ON public.member_w9 FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.may_read_member_records(account_member_id));

-- ---------------------------------------------------------------------------------------------------------
-- 6. The browser no longer adds a second person or writes a payment
-- ---------------------------------------------------------------------------------------------------------
-- The sign-up page still creates the account holder's own row.
DROP POLICY IF EXISTS "Buyers add their own account members" ON public.account_members;
CREATE POLICY "Buyers add their own account members" ON public.account_members FOR INSERT TO authenticated
  WITH CHECK (role = 'primary' AND EXISTS (SELECT 1 FROM public.buyer_accounts b WHERE b.id = account_members.buyer_account_id AND b.auth_user_id = auth.uid()));

DROP POLICY IF EXISTS "Buyers create own enrollment payments" ON public.buyer_enrollment_payments;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.buyer_enrollment_payments FROM anon, authenticated;

NOTIFY pgrst, 'reload schema';

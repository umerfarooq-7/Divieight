-- Protect buyer status: only the server can issue a Golden Ticket or mark a buyer as verified.
--
-- Run after: account-members.sql, member-steps.sql and reservation-guard.sql.
-- Run AFTER the code that goes with it is live: the older onboarding pages wrote these columns from the browser and would be refused.
-- Safe to re-run. No account, member or status is changed.
-- (account-members-verify.sql changes members as a signed-in buyer, so it reports a refusal once this has run. That is expected.)
--
-- What it does:
--   1. buyer_accounts: a signed-in buyer can change only the columns listed in buyer_account_browser_columns(). Every other column, and any column
--      added later, is changed by the server (or by an admin, as before).
--   2. New buyer_accounts rows from the browser carry only the login, email and phone. Everything else starts at its default.
--   3. account_members: identity, selfie and eligibility results are never written from the browser.
--   4. signed_documents: a buyer's browser can record only the independent advice notice. The PRA and the Hold Harmless go through the server.
--   5. The last query lists what is protected on buyer_accounts, for reference.

-- ---------------------------------------------------------------------------------------------------------
-- 1. buyer_accounts: what a buyer may change
-- ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.buyer_account_browser_columns()
RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY[
    'phone',
    'last_activity_at', 'stall_warning_sent_at',
    'lifestyle_perks_consent', 'lifestyle_perks_consent_at', 'lifestyle_perks_prompt_dismissed_at',
    'updated_at'
  ];
$$;

-- Runs as whoever makes the change (not SECURITY DEFINER), so is_platform_writer() can tell the server from a buyer.
CREATE OR REPLACE FUNCTION public.buyer_accounts_status_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  _changed text;
BEGIN
  IF public.is_platform_writer() OR public.has_role(auth.uid(), 'admin') THEN
    RETURN NEW;
  END IF;
  SELECT string_agg(n.key, ', ' ORDER BY n.key) INTO _changed
  FROM jsonb_each(to_jsonb(NEW)) n
  WHERE n.value IS DISTINCT FROM (to_jsonb(OLD) -> n.key)
    AND NOT (n.key = ANY (public.buyer_account_browser_columns()));
  IF _changed IS NOT NULL THEN
    RAISE EXCEPTION 'Only divieight can change this on a buyer account: %', _changed USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS buyer_accounts_status_guard ON public.buyer_accounts;
CREATE TRIGGER buyer_accounts_status_guard BEFORE UPDATE ON public.buyer_accounts
  FOR EACH ROW EXECUTE FUNCTION public.buyer_accounts_status_guard();

-- ---------------------------------------------------------------------------------------------------------
-- 2. New accounts: only these columns can be given from the browser
-- ---------------------------------------------------------------------------------------------------------
REVOKE INSERT, DELETE, TRUNCATE ON public.buyer_accounts FROM anon, authenticated;
REVOKE UPDATE ON public.buyer_accounts FROM anon;
GRANT INSERT (auth_user_id, email, phone) ON public.buyer_accounts TO authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- 3. account_members: added with a name and an email; everything after that is the server's
-- ---------------------------------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Buyers update their own account members" ON public.account_members;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.account_members FROM anon, authenticated;
GRANT INSERT (buyer_account_id, full_name, role, email) ON public.account_members TO authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- 4. signed_documents: a Golden Ticket needs the PRA and the Hold Harmless, so a buyer can't write those rows directly
-- ---------------------------------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Buyers can create their own signed documents" ON public.signed_documents;
CREATE POLICY "Buyers can create their own signed documents" ON public.signed_documents FOR INSERT TO authenticated
  WITH CHECK (
    document_type = 'block_5_independent_advice'
    AND buyer_account_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.buyer_accounts b WHERE b.id = signed_documents.buyer_account_id AND b.auth_user_id = auth.uid())
  );
-- A seller's own document never names a buyer account (otherwise a buyer could use the seller rule to write a PRA).
DROP POLICY IF EXISTS "Sellers can create their own signed documents" ON public.signed_documents;
CREATE POLICY "Sellers can create their own signed documents" ON public.signed_documents FOR INSERT
  WITH CHECK (auth.uid() = seller_id AND buyer_account_id IS NULL);

NOTIFY pgrst, 'reload schema';

-- ---------------------------------------------------------------------------------------------------------
-- 5. Every column a buyer can no longer change directly
-- ---------------------------------------------------------------------------------------------------------
SELECT column_name AS protected_column
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'buyer_accounts' AND NOT (column_name = ANY (public.buyer_account_browser_columns()))
ORDER BY ordinal_position;

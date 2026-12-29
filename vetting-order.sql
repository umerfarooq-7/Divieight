-- divieight: the bank check comes before the Hold Harmless.
--
-- Run in the Supabase SQL editor AFTER account-members.sql, member-steps.sql and protect-buyer-status.sql. Safe to run again. No account is changed by running it.
--
-- Uploaded bank statements are approved by setting liquidity_status to 'manually_approved' (or liquidity_verified to true) on the buyer account.
-- From now on that also moves an account waiting on its bank check to its next step:
--   hold_harmless_pending   someone on the account still has to sign the Hold Harmless
--   golden_ticket_pending   everyone had already signed it
-- The bank link does the same in the code (statusAfterBankCheck in src/lib/member-steps.server.ts). onboarding_status is plain text, so the new value needs no other change.

CREATE OR REPLACE FUNCTION public.buyer_account_after_bank_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.onboarding_status = 'liquidity_pending'
     AND (NEW.liquidity_verified IS TRUE OR NEW.liquidity_status = 'manually_approved')
     AND NOT (OLD.liquidity_verified IS TRUE OR OLD.liquidity_status IS NOT DISTINCT FROM 'manually_approved') THEN
    NEW.onboarding_status := CASE WHEN EXISTS (
      SELECT 1 FROM public.account_members m
      WHERE m.buyer_account_id = NEW.id AND m.status = 'active'
        AND NOT EXISTS (
          SELECT 1 FROM public.signed_documents d
          WHERE d.buyer_account_id = NEW.id AND d.document_type = 'HOLD_HARMLESS'
            -- A signature from before members were named on them is the account holder's.
            AND (d.account_member_id = m.id OR (d.account_member_id IS NULL AND m.role = 'primary'))
        )
    ) THEN 'hold_harmless_pending' ELSE 'golden_ticket_pending' END;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.buyer_account_after_bank_check() FROM PUBLIC, anon, authenticated;

-- Named to run after buyer_accounts_status_guard, so a change a buyer isn't allowed to make is refused first.
DROP TRIGGER IF EXISTS buyer_accounts_z_after_bank_check ON public.buyer_accounts;
CREATE TRIGGER buyer_accounts_z_after_bank_check BEFORE UPDATE OF liquidity_verified, liquidity_status ON public.buyer_accounts
  FOR EACH ROW EXECUTE FUNCTION public.buyer_account_after_bank_check();

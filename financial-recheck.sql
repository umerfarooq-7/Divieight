-- Client change C5: a bank check is current for 30 days (PRA section 2.1; Terms, Block 1).
-- Run in the Supabase SQL editor AFTER listing-lifecycle.sql. Safe to run again.
--
--   1. bank_checks keeps the result (yes or no), the time, the reason and the provider's reference of every check. Never an amount.
--   2. A share is reserved, and an offer is confirmed, only with a check that is current. The database refuses it otherwise.
--   3. divieight's approval of uploaded statements counts as a check from that day.
--   4. No balance stays in the database: the test balances kept with the earlier bank links are cleared, and none can be saved again.
--
-- Buyers whose last check has a date keep it. A buyer without one is checked at their next step, and nothing is blocked before that.

CREATE TABLE IF NOT EXISTS public.bank_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_account_id uuid NOT NULL REFERENCES public.buyer_accounts(id) ON DELETE CASCADE,
  property_id uuid REFERENCES public.properties(id) ON DELETE SET NULL,
  reason text NOT NULL CHECK (reason IN ('vetting', 'interest', 'join', 'authorization', 'closing_funds', 'manual_review', 'retry')),
  -- The authorization request, or the closing funds notice, this check was made for.
  subject_id uuid,
  result text NOT NULL CHECK (result IN ('yes', 'no')),
  provider text NOT NULL,
  provider_reference text,
  checked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bank_checks_account_idx ON public.bank_checks (buyer_account_id, checked_at DESC);
CREATE INDEX IF NOT EXISTS bank_checks_subject_idx ON public.bank_checks (subject_id) WHERE subject_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS bank_checks_property_idx ON public.bank_checks (property_id) WHERE property_id IS NOT NULL;
COMMENT ON TABLE public.bank_checks IS 'Yes or no, never an amount. Written and read by the server only: other members, agents and buyers are never told.';
ALTER TABLE public.bank_checks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bank_checks FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.bank_checks TO service_role;
-- No policy: no browser reads this table.

-- Is the account's last check a yes of at most 30 days ago? The closing check compares another amount, so it says nothing here.
CREATE OR REPLACE FUNCTION public.bank_check_current(_account uuid, _at timestamptz DEFAULT now())
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE((SELECT c.result = 'yes' AND c.checked_at >= _at - interval '30 days' FROM public.bank_checks c
                    WHERE c.buyer_account_id = _account AND c.reason <> 'closing_funds' ORDER BY c.checked_at DESC, c.result LIMIT 1), false);
$$;
REVOKE ALL ON FUNCTION public.bank_check_current(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bank_check_current(uuid, timestamptz) TO service_role;

-- ---------------------------------------------------------------------------------------------------------
-- The steps that need it, whichever way they are made
-- ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reservation_needs_bank_check()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status = 'reserved' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'reserved') AND NOT public.bank_check_current(NEW.buyer_account_id) THEN
    RAISE EXCEPTION 'BANK_CHECK: this account''s bank check is not current.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS reservation_needs_bank_check ON public.pod_reservations;
CREATE TRIGGER reservation_needs_bank_check BEFORE INSERT OR UPDATE OF status ON public.pod_reservations FOR EACH ROW EXECUTE FUNCTION public.reservation_needs_bank_check();

-- Confirming an offer needs a yes for that request itself. Declining never does.
CREATE OR REPLACE FUNCTION public.offer_needs_bank_check()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _r record;
BEGIN
  IF NEW.decision <> 'confirmed' THEN RETURN NEW; END IF;
  SELECT buyer_account_id, action_type INTO _r FROM public.authorization_requests WHERE id = NEW.request_id;
  IF _r.action_type IN ('offer_tender', 'offer_revision', 'counter_offer_acceptance', 'final_repa_acceptance')
     AND NOT COALESCE((SELECT c.result = 'yes' AND c.checked_at >= now() - interval '30 days' FROM public.bank_checks c
                        WHERE c.subject_id = NEW.request_id AND c.buyer_account_id = _r.buyer_account_id AND c.reason = 'authorization' ORDER BY c.checked_at DESC, c.result LIMIT 1), false)
     -- Statements that were approved after the request was made count too.
     AND NOT EXISTS (SELECT 1 FROM public.bank_checks m JOIN public.authorization_requests a ON a.id = NEW.request_id
                      WHERE m.buyer_account_id = _r.buyer_account_id AND m.reason = 'manual_review' AND m.result = 'yes' AND m.checked_at >= a.created_at AND m.checked_at >= now() - interval '30 days') THEN
    RAISE EXCEPTION 'BANK_CHECK: this offer needs a bank check first.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS offer_needs_bank_check ON public.authorization_responses;
CREATE TRIGGER offer_needs_bank_check BEFORE INSERT OR UPDATE OF decision ON public.authorization_responses FOR EACH ROW EXECUTE FUNCTION public.offer_needs_bank_check();

-- ---------------------------------------------------------------------------------------------------------
-- Statements approved by divieight (buyer_accounts.liquidity_status set to 'manually_approved')
-- ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.manual_review_is_bank_check()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.liquidity_status IS DISTINCT FROM 'manually_approved' OR OLD.liquidity_status IS NOT DISTINCT FROM 'manually_approved' THEN RETURN NEW; END IF;
  IF TG_WHEN = 'BEFORE' THEN
    NEW.liquidity_verified := true;
    NEW.liquidity_verified_at := now();
    RETURN NEW;
  END IF;
  INSERT INTO public.bank_checks (buyer_account_id, reason, result, provider) VALUES (NEW.id, 'manual_review', 'yes', 'document_review');
  RETURN NULL;
END;
$$;
-- The names decide the order: before the one that opens the next vetting step.
DROP TRIGGER IF EXISTS buyer_accounts_manual_review ON public.buyer_accounts;
CREATE TRIGGER buyer_accounts_manual_review BEFORE UPDATE OF liquidity_status ON public.buyer_accounts FOR EACH ROW EXECUTE FUNCTION public.manual_review_is_bank_check();
DROP TRIGGER IF EXISTS buyer_accounts_manual_review_check ON public.buyer_accounts;
CREATE TRIGGER buyer_accounts_manual_review_check AFTER UPDATE OF liquidity_status ON public.buyer_accounts FOR EACH ROW EXECUTE FUNCTION public.manual_review_is_bank_check();
-- Accounts approved before today can reserve too, once their check is current.
UPDATE public.buyer_accounts SET liquidity_verified = true WHERE liquidity_status = 'manually_approved' AND liquidity_verified IS NOT TRUE;

-- ---------------------------------------------------------------------------------------------------------
-- Closing funds: a notice whose check could not be made yet is tried again by the daily closing funds job
-- ---------------------------------------------------------------------------------------------------------
DO $$ BEGIN
  IF to_regclass('public.closing_funds_obligations') IS NOT NULL THEN
    ALTER TABLE public.closing_funds_obligations ADD COLUMN IF NOT EXISTS bank_check_due boolean NOT NULL DEFAULT false;
    COMMENT ON COLUMN public.closing_funds_obligations.bank_check_due IS 'The provider could not answer when the notice went out: the job checks again.';
  END IF;
END $$;

-- ---------------------------------------------------------------------------------------------------------
-- Checks that have a date, and the balances that must not be here
-- ---------------------------------------------------------------------------------------------------------
INSERT INTO public.bank_checks (buyer_account_id, reason, result, provider, checked_at)
  SELECT b.id, 'vetting', 'yes', 'earlier_check', b.liquidity_verified_at FROM public.buyer_accounts b
   WHERE b.liquidity_verified IS TRUE AND b.liquidity_verified_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.bank_checks c WHERE c.buyer_account_id = b.id);

UPDATE public.account_liquidity_links SET balances = '[]'::jsonb WHERE balances <> '[]'::jsonb;
ALTER TABLE public.account_liquidity_links DROP CONSTRAINT IF EXISTS account_liquidity_links_no_balances;
ALTER TABLE public.account_liquidity_links ADD CONSTRAINT account_liquidity_links_no_balances CHECK (balances = '[]'::jsonb);
COMMENT ON COLUMN public.account_liquidity_links.balances IS 'Always empty: divieight keeps no balance.';

NOTIFY pgrst, 'reload schema';

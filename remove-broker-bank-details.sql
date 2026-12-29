-- The platform keeps no broker bank details. Run once in the Supabase SQL editor, AFTER brokers-onboarding.sql, brokers-tax-form-gate.sql,
-- eo-expiry-tracking.sql and tax-forms.sql. Safe to re-run. It deletes nothing: values saved before stay in the database, hidden and unused.
--
--   1. Nobody can write the bank columns any more, whoever asks.
--   2. No signed-in user can read them. Every other column is read as before.
--   3. Brokers waiting at the old "banking" step move to the tax form step, under its new name.

-- 1. No more writes
CREATE OR REPLACE FUNCTION public.brokers_no_bank_details()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  o jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ELSE '{}'::jsonb END;
  n jsonb := to_jsonb(NEW);
  c text;
BEGIN
  FOREACH c IN ARRAY ARRAY['bank_account_last4', 'bank_routing_last4', 'bank_account_holder', 'bank_account_secure_ref', 'bank_details_saved_at'] LOOP
    IF (n ->> c) IS DISTINCT FROM (o ->> c) THEN
      RAISE EXCEPTION 'divieight doesn''t keep broker bank details. The title company pays commission at closing.' USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS brokers_no_bank_details ON public.brokers;
CREATE TRIGGER brokers_no_bank_details BEFORE INSERT OR UPDATE ON public.brokers FOR EACH ROW EXECUTE FUNCTION public.brokers_no_bank_details();

-- 2. No reads: signed-in users are given every column except these.
-- A column added to brokers later is not readable until it is granted too: GRANT SELECT (new_column) ON public.brokers TO authenticated;
DO $$
DECLARE
  cols text;
BEGIN
  SELECT string_agg(quote_ident(column_name), ', ') INTO cols
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'brokers'
     AND column_name NOT IN ('bank_account_last4', 'bank_routing_last4', 'bank_account_holder', 'bank_account_secure_ref', 'bank_details_saved_at');
  REVOKE SELECT ON public.brokers FROM PUBLIC, anon, authenticated;
  EXECUTE format('GRANT SELECT (%s) ON public.brokers TO authenticated', cols);
END $$;

-- 3. The step's new name
UPDATE public.brokers SET onboarding_status = 'tax_form_pending' WHERE onboarding_status = 'banking_pending';

NOTIFY pgrst, 'reload schema';

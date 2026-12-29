-- Identity checks: who answered, and their reference. Run once in the Supabase SQL editor, AFTER member-liveness.sql, eligibility-results.sql and
-- one-account-one-fee.sql. Safe to re-run. It changes and deletes no existing record.
--
--   1. ID scans get their own append-only table; selfie checks and screenings get the provider's reference.
--   2. A buyer's browser can no longer read screenings or the reasons behind a result. The app shows the result through the server.
--   3. The hourly retry of a screening the provider didn't answer.

-- ---------------------------------------------------------------------------------------------------------
-- 1. What is saved with each check
-- ---------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.member_id_scans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_member_id uuid NOT NULL REFERENCES public.account_members(id),
  buyer_account_id uuid NOT NULL REFERENCES public.buyer_accounts(id),
  provider text NOT NULL,
  provider_reference text,
  status text NOT NULL CHECK (status IN ('passed', 'failed', 'inconclusive', 'error')),
  reason_code text,
  checked_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS member_id_scans_member_idx ON public.member_id_scans (account_member_id, created_at);
CREATE INDEX IF NOT EXISTS member_id_scans_account_idx ON public.member_id_scans (buyer_account_id);

DROP TRIGGER IF EXISTS member_id_scans_append_only ON public.member_id_scans;
CREATE TRIGGER member_id_scans_append_only BEFORE UPDATE OR DELETE ON public.member_id_scans FOR EACH ROW EXECUTE FUNCTION public.eligibility_append_only();
DROP TRIGGER IF EXISTS member_id_scans_member_guard ON public.member_id_scans;
CREATE TRIGGER member_id_scans_member_guard BEFORE INSERT ON public.member_id_scans FOR EACH ROW EXECUTE FUNCTION public.eligibility_member_guard();

ALTER TABLE public.member_id_scans ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.member_id_scans FROM anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.member_id_scans TO service_role;

ALTER TABLE public.member_liveness_checks ADD COLUMN IF NOT EXISTS provider_reference text;
ALTER TABLE public.member_sanctions_screenings ADD COLUMN IF NOT EXISTS provider_reference text;

-- As before (a 'pending' attempt may be resolved once, nothing else changes, nothing is deleted), and the reference is filled in with the answer.
CREATE OR REPLACE FUNCTION public.member_liveness_immutable()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Liveness attempts are never deleted.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status = 'pending'
     AND (to_jsonb(NEW) - 'status' - 'reason_code' - 'checked_at' - 'provider_reference') = (to_jsonb(OLD) - 'status' - 'reason_code' - 'checked_at' - 'provider_reference') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A liveness attempt can''t be changed. Take a new one instead.' USING ERRCODE = 'insufficient_privilege';
END;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 2. Screenings and reasons are read by the server only
-- ---------------------------------------------------------------------------------------------------------
DROP POLICY IF EXISTS "buyers and admins read member_sanctions_screenings" ON public.member_sanctions_screenings;
DROP POLICY IF EXISTS "buyers and admins read eligibility_results" ON public.eligibility_results;
REVOKE ALL ON public.member_sanctions_screenings, public.eligibility_results FROM anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- 3. The hourly retry: a copy of a job that is already scheduled, so its address and secret are reused and none has to be typed here
-- ---------------------------------------------------------------------------------------------------------
DO $$
DECLARE
  cmd text;
BEGIN
  IF to_regclass('cron.job') IS NULL THEN
    RAISE NOTICE 'pg_cron is not set up here: nothing was scheduled.';
    RETURN;
  END IF;
  EXECUTE $q$SELECT command FROM cron.job WHERE jobname = 'divieight-held-reminders'$q$ INTO cmd;
  IF cmd IS NULL OR position('held-reminder-sweep' IN cmd) = 0 THEN
    RAISE NOTICE 'The scheduled jobs are not set up yet: run cron-sweeps.sql, then run this file again.';
    RETURN;
  END IF;
  EXECUTE $q$SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'divieight-identity-screening'$q$;
  EXECUTE format('SELECT cron.schedule(%L, %L, %L)', 'divieight-identity-screening', '55 * * * *', replace(cmd, 'held-reminder-sweep', 'identity-screening-sweep'));
END $$;

NOTIFY pgrst, 'reload schema';

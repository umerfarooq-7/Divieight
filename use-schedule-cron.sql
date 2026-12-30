-- Runs the Use Schedule job every 15 minutes: it opens and closes selection windows, sends reminders and makes the drafts.
--
-- Run after: cron-sweeps.sql and use-schedule.sql, once the code that goes with it is live. Safe to re-run.
-- There is nothing to fill in: the address and the secret are copied from the calendar job that cron-sweeps.sql made.
-- If cron-sweeps.sql is run again later with a new secret, run this file again too.

DO $$
DECLARE _command text;
BEGIN
  SELECT command INTO _command FROM cron.job WHERE jobname = 'divieight-use-calendar-sweep';
  -- cron-sweeps.sql makes the Use Schedule job itself now, and use-schedule-exchanges.sql ends the calendar job.
  IF _command IS NULL AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'divieight-use-schedule-sweep') THEN RETURN; END IF;
  IF _command IS NULL OR position('/api/public/use-calendar-sweep' IN _command) = 0 THEN
    RAISE EXCEPTION 'The scheduled jobs are not set up yet. Run cron-sweeps.sql first, then this file.';
  END IF;
  IF position('<SWEEP_SECRET>' IN _command) > 0 THEN
    RAISE EXCEPTION 'cron-sweeps.sql was run without the secret. Put the secret in that file, run it again, then run this file.';
  END IF;
  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'divieight-use-schedule-sweep';
  PERFORM cron.schedule('divieight-use-schedule-sweep', '*/15 * * * *', replace(_command, '/api/public/use-calendar-sweep', '/api/public/use-schedule-sweep'));
END $$;

-- One row, active, is the good answer.
SELECT jobname, schedule, active FROM cron.job WHERE jobname = 'divieight-use-schedule-sweep';

-- Set-aside week credits (Operating Agreement 5.a.4): every share gets back its part of the Administrator Compensation for each set-aside week.
--
-- Run after: use-schedule.sql and monthly-statements.sql. Safe to re-run. If monthly-statements.sql is run again later, run this file again too.
--
-- What it adds:
--   use_schedule_credits             one row per share and set-aside week. Rows are only added.
--   add_set_aside_credits(...)       adds the eight credits of a week once it has ended. The amount is the yearly compensation of one share divided by the weeks of the use year.
--   build_statement_snapshot(...)    the monthly statement also lists the member's credits of that month. A statement without credits stays exactly as it was.

CREATE TABLE IF NOT EXISTS public.use_schedule_credits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  year_id uuid NOT NULL REFERENCES public.use_schedule_years(id) ON DELETE CASCADE,
  -- The Friday the set-aside week began.
  week_start date NOT NULL,
  place_number integer NOT NULL CHECK (place_number BETWEEN 1 AND 8),
  owner_key text NOT NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  -- What it was worked out from.
  yearly_compensation_cents bigint NOT NULL,
  weeks_in_year integer NOT NULL CHECK (weeks_in_year IN (52, 53)),
  -- The day at the home when the credit was added. It decides the monthly statement it is on.
  credited_on date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (property_id, week_start, place_number)
);
CREATE INDEX IF NOT EXISTS use_schedule_credits_owner_idx ON public.use_schedule_credits (property_id, owner_key, credited_on);
CREATE INDEX IF NOT EXISTS use_schedule_credits_year_idx ON public.use_schedule_credits (year_id);

CREATE OR REPLACE FUNCTION public.use_schedule_credits_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  -- Only when the whole home is removed.
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'A credit is never changed or deleted.' USING ERRCODE = 'check_violation';
END;
$$;
DROP TRIGGER IF EXISTS use_schedule_credits_history ON public.use_schedule_credits;
CREATE TRIGGER use_schedule_credits_history BEFORE UPDATE OR DELETE ON public.use_schedule_credits FOR EACH ROW EXECUTE FUNCTION public.use_schedule_credits_guard();

-- Returns how many credits were added: 8 the first time, 0 after that, and 0 while no compensation is entered.
CREATE OR REPLACE FUNCTION public.add_set_aside_credits(_year uuid, _week_start date)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _y public.use_schedule_years%ROWTYPE; _s public.use_schedule_settings%ROWTYPE; _amount bigint; _added integer;
BEGIN
  SELECT * INTO _y FROM public.use_schedule_years WHERE id = _year FOR SHARE;
  IF NOT FOUND OR _y.status <> 'published' THEN RAISE EXCEPTION 'That use year is not published.' USING ERRCODE = 'check_violation'; END IF;
  SELECT * INTO _s FROM public.use_schedule_settings WHERE property_id = _y.property_id;
  IF NOT EXISTS (SELECT 1 FROM public.use_schedule_weeks WHERE year_id = _year AND start_date = _week_start AND kind = 'set_aside') THEN
    RAISE EXCEPTION 'That is not a set-aside week.' USING ERRCODE = 'check_violation';
  END IF;
  IF public.use_schedule_now() < (_week_start + 7 + time '10:00') AT TIME ZONE _s.time_zone THEN RAISE EXCEPTION 'That week has not ended yet.' USING ERRCODE = 'check_violation'; END IF;
  _amount := round(_s.administrator_compensation_cents::numeric / _y.week_count);
  IF COALESCE(_amount, 0) <= 0 THEN RETURN 0; END IF;
  INSERT INTO public.use_schedule_credits (property_id, year_id, week_start, place_number, owner_key, amount_cents, yearly_compensation_cents, weeks_in_year, credited_on)
    SELECT _y.property_id, _year, _week_start, p.place_number, p.owner_key, _amount, _s.administrator_compensation_cents, _y.week_count, (public.use_schedule_now() AT TIME ZONE _s.time_zone)::date
      FROM public.use_schedule_places p WHERE p.property_id = _y.property_id AND p.valid_to IS NULL
    ON CONFLICT (property_id, week_start, place_number) DO NOTHING;
  GET DIAGNOSTICS _added = ROW_COUNT;
  IF _added > 0 THEN
    PERFORM public.use_schedule_audit(NULL, 'use_schedule.credits_added', _y.property_id, jsonb_build_object('year_id', _year, 'year_number', _y.year_number, 'week_start', _week_start, 'credits', _added, 'amount_cents', _amount));
  END IF;
  RETURN _added;
END;
$$;

-- The statement function of monthly-statements.sql keeps its work under a new name, and a new one adds the credits to it.
DO $do$ BEGIN
  IF to_regprocedure('public.build_statement_snapshot(uuid,uuid,text)') IS NULL THEN
    RAISE NOTICE 'The monthly statements are not installed. Run monthly-statements.sql, then this file again, to put the credits on them.';
    RETURN;
  END IF;
  IF to_regprocedure('public.build_statement_snapshot_books(uuid,uuid,text)') IS NULL THEN
    ALTER FUNCTION public.build_statement_snapshot(uuid, uuid, text) RENAME TO build_statement_snapshot_books;
  END IF;
  EXECUTE $create$
    CREATE OR REPLACE FUNCTION public.build_statement_snapshot(_property uuid, _member uuid, _period text)
    RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = public AS $$
    BEGIN
      RETURN public.build_statement_snapshot_books(_property, _member, _period) || COALESCE((
        SELECT jsonb_build_object('set_aside_credits', jsonb_build_object('total_cents', sum(amount_cents)::bigint,
            'items', jsonb_agg(jsonb_build_object('week_start', week_start, 'amount_cents', amount_cents) ORDER BY week_start, place_number)))
          FROM public.use_schedule_credits
          WHERE property_id = _property AND owner_key IN (_member::text, 'seller:' || _member::text)
            AND credited_on >= (_period || '-01')::date AND credited_on < (_period || '-01')::date + interval '1 month'
          HAVING count(*) > 0), '{}'::jsonb);
    END;
    $$ $create$;
  REVOKE ALL ON FUNCTION public.build_statement_snapshot(uuid, uuid, text), public.build_statement_snapshot_books(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.build_statement_snapshot(uuid, uuid, text), public.build_statement_snapshot_books(uuid, uuid, text) TO service_role;
END $do$;

ALTER TABLE public.use_schedule_credits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.use_schedule_credits FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.use_schedule_credits TO authenticated, service_role;
DROP POLICY IF EXISTS "Owners read their own credits" ON public.use_schedule_credits;
CREATE POLICY "Owners read their own credits" ON public.use_schedule_credits FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.is_own_holder_key(auth.uid(), owner_key));

REVOKE ALL ON FUNCTION public.use_schedule_credits_guard(), public.add_set_aside_credits(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_set_aside_credits(uuid, date) TO service_role;

NOTIFY pgrst, 'reload schema';

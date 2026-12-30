-- The Use Schedule (Operating Agreement, Exhibit C): tables, rules and access.
--
-- Run after: use-calendar.sql, owner-dashboard.sql, one-account-one-fee.sql and property-priority-rank.sql.
-- Safe to re-run. It only adds. The old use_calendar tables and their data are not touched.
--
-- What it adds:
--   use_schedule_settings     per home: the two off-season dates, time zone, closing date, property manager, yearly Administrator Compensation per share.
--   use_schedule_places       the eight places, one per share, in year 1 order. When a share changes hands the place stays and its Owner changes. History is kept.
--   use_schedule_years        one row per use year: preparing, window_open, draft, needs_review, published.
--   use_schedule_preferences  one ranked list of holidays per place and year.
--   use_schedule_weeks        every week of a year, with its place and Owner.
--   use_schedule_changes      every exchange, gift, transfer, correction and rebuild after publishing. Rows are only added.
--   use_schedule_notices      what was sent to whom, so nothing is sent twice.
--
-- Everything is written by the functions below, which only the server may call. An "owner key" is a Buyer Account id, or 'seller:' and the seller's id.

-- ---------------------------------------------------------------------------------------------------------
-- 1. Small helpers
-- ---------------------------------------------------------------------------------------------------------
-- The clock for every window. One place, so a test can move it.
CREATE OR REPLACE FUNCTION public.use_schedule_now()
RETURNS timestamptz LANGUAGE sql VOLATILE SET search_path = public AS $$ SELECT clock_timestamp() $$;

-- "04-15": a real month and day.
CREATE OR REPLACE FUNCTION public.use_schedule_month_day(_value text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT _value ~ '^(0[1-9]|1[0-2])-[0-3][0-9]$'
     AND substr(_value, 4)::integer BETWEEN 1 AND (ARRAY[31,29,31,30,31,30,31,31,30,31,30,31])[substr(_value, 1, 2)::integer];
$$;

-- A list of one to eight holidays, none twice.
CREATE OR REPLACE FUNCTION public.use_schedule_holiday_list(_list text[])
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT cardinality(_list) BETWEEN 1 AND 8 AND array_position(_list, NULL) IS NULL
     AND _list <@ ARRAY['new_years','mlk','presidents','memorial','independence','labor','thanksgiving','christmas']
     AND (SELECT count(DISTINCT h) FROM unnest(_list) h) = cardinality(_list);
$$;

CREATE OR REPLACE FUNCTION public.use_schedule_audit(_actor uuid, _action text, _property uuid, _meta jsonb)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.audit_log (actor_id, actor_type, action_type, entity_type, entity_id, metadata)
    VALUES (_actor, CASE WHEN _actor IS NULL THEN 'system' WHEN _action = 'use_schedule.list_saved' THEN 'owner' ELSE 'admin' END, _action, 'use_schedule', _property::text, _meta);
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.use_schedule_settings (
  property_id uuid PRIMARY KEY REFERENCES public.properties(id) ON DELETE CASCADE,
  -- Month and day, "04-15".
  spring_date text CHECK (public.use_schedule_month_day(spring_date)),
  fall_date text CHECK (public.use_schedule_month_day(fall_date)),
  time_zone text,
  -- The planned closing date until the real one is recorded. Use year 1 begins on the first Friday after it.
  closing_date date,
  closing_is_final boolean NOT NULL DEFAULT false,
  year_one_start date CHECK (extract(isodow FROM year_one_start) = 5),
  property_manager_name text,
  property_manager_email text,
  -- For one share and one year. Empty means no credit is made for set-aside weeks.
  administrator_compensation_cents integer CHECK (administrator_compensation_cents >= 0),
  -- Set when the first window opens. The off-season dates stay the same every year after that (C.4).
  dates_locked_at timestamptz,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (closing_date IS NULL OR year_one_start IS NULL OR year_one_start > closing_date)
);

CREATE TABLE IF NOT EXISTS public.use_schedule_places (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  place_number integer NOT NULL CHECK (place_number BETWEEN 1 AND 8),
  share_number integer NOT NULL CHECK (share_number BETWEEN 1 AND 8),
  owner_key text NOT NULL CHECK (owner_key <> ''),
  valid_from timestamptz NOT NULL DEFAULT clock_timestamp(),
  valid_to timestamptz,
  reason text NOT NULL,
  created_by uuid
);
CREATE UNIQUE INDEX IF NOT EXISTS use_schedule_places_current_place ON public.use_schedule_places (property_id, place_number) WHERE valid_to IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS use_schedule_places_current_share ON public.use_schedule_places (property_id, share_number) WHERE valid_to IS NULL;

CREATE TABLE IF NOT EXISTS public.use_schedule_years (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  year_number integer NOT NULL CHECK (year_number >= 1),
  start_date date NOT NULL CHECK (extract(isodow FROM start_date) = 5),
  end_date date NOT NULL,
  week_count integer GENERATED ALWAYS AS ((end_date - start_date) / 7) STORED,
  status text NOT NULL DEFAULT 'preparing' CHECK (status IN ('preparing', 'window_open', 'draft', 'needs_review', 'published')),
  window_opens_at timestamptz,
  window_closes_at timestamptz,
  window_opened_at timestamptz,
  reminder_sent_at timestamptz,
  -- The place numbers in the order of this year, saved when the window opens.
  selection_order integer[],
  review_reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Each decision of the allocation: which choice an Owner got, and every exchange.
  allocation_log jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Moves on every draft, so nobody publishes or changes a draft they have not seen.
  draft_version integer NOT NULL DEFAULT 0,
  drafted_at timestamptz,
  published_at timestamptz,
  published_by uuid,
  -- Only when a year was published although a rule could not be met.
  published_with_problem_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (property_id, year_number),
  CHECK ((end_date - start_date) IN (364, 371)),
  CHECK (window_closes_at > window_opens_at),
  CHECK (status = 'preparing' OR (window_opened_at IS NOT NULL AND cardinality(selection_order) = 8)),
  CHECK ((status = 'published') = (published_at IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS public.use_schedule_preferences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  year_id uuid NOT NULL REFERENCES public.use_schedule_years(id) ON DELETE CASCADE,
  property_id uuid NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  place_number integer NOT NULL CHECK (place_number BETWEEN 1 AND 8),
  -- First choice first.
  ranking text[] NOT NULL CHECK (public.use_schedule_holiday_list(ranking)),
  submitted_by uuid NOT NULL,
  submitted_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (year_id, place_number)
);

CREATE TABLE IF NOT EXISTS public.use_schedule_weeks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  year_id uuid NOT NULL REFERENCES public.use_schedule_years(id) ON DELETE CASCADE,
  property_id uuid NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  week_number integer NOT NULL CHECK (week_number BETWEEN 1 AND 53),
  start_date date NOT NULL CHECK (extract(isodow FROM start_date) = 5),
  end_date date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('holiday', 'open', 'set_aside')),
  holiday text CHECK (holiday IS NULL OR public.use_schedule_holiday_list(ARRAY[holiday])),
  -- "Memorial Day", or "Memorial Day (nearest week)".
  label text,
  place_number integer CHECK (place_number BETWEEN 1 AND 8),
  owner_key text,
  UNIQUE (year_id, week_number),
  UNIQUE (year_id, start_date),
  CHECK (end_date = start_date + 7),
  CHECK ((kind = 'holiday') = (holiday IS NOT NULL)),
  CHECK ((place_number IS NULL) = (owner_key IS NULL)),
  CHECK (kind <> 'set_aside' OR owner_key IS NULL)
);
CREATE INDEX IF NOT EXISTS use_schedule_weeks_owner_idx ON public.use_schedule_weeks (property_id, owner_key, end_date);

CREATE TABLE IF NOT EXISTS public.use_schedule_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  year_id uuid REFERENCES public.use_schedule_years(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('exchange', 'gift', 'transfer', 'correction', 'rebuild')),
  before jsonb NOT NULL,
  after jsonb NOT NULL,
  reason text NOT NULL CHECK (btrim(reason) <> ''),
  changed_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS use_schedule_changes_property_idx ON public.use_schedule_changes (property_id, created_at);

CREATE TABLE IF NOT EXISTS public.use_schedule_notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  year_id uuid REFERENCES public.use_schedule_years(id) ON DELETE CASCADE,
  kind text NOT NULL,
  recipient text NOT NULL,
  dedupe_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  detail text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------------------------------------
-- 3. Rules on the tables themselves
-- ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.use_schedule_settings_rules()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.dates_locked_at IS NOT NULL
     AND (NEW.spring_date, NEW.fall_date, NEW.dates_locked_at) IS DISTINCT FROM (OLD.spring_date, OLD.fall_date, OLD.dates_locked_at) THEN
    RAISE EXCEPTION 'The off-season dates are fixed since the first selection window opened. They stay the same every year (Exhibit C, C.4).' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.time_zone IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.time_zone IS DISTINCT FROM OLD.time_zone) THEN
    BEGIN
      PERFORM now() AT TIME ZONE NEW.time_zone;
    EXCEPTION WHEN invalid_parameter_value THEN
      RAISE EXCEPTION '% is not a time zone.', NEW.time_zone USING ERRCODE = 'check_violation';
    END;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS use_schedule_settings_rules ON public.use_schedule_settings;
CREATE TRIGGER use_schedule_settings_rules BEFORE INSERT OR UPDATE ON public.use_schedule_settings
  FOR EACH ROW EXECUTE FUNCTION public.use_schedule_settings_rules();

-- A list only changes while the window is open, by the database clock. The year row is locked, so a list can't slip in while the draft is made.
CREATE OR REPLACE FUNCTION public.use_schedule_preference_rules()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _y public.use_schedule_years%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() < 2 THEN RAISE EXCEPTION 'A holiday list is never deleted.' USING ERRCODE = 'check_violation'; END IF;
    RETURN OLD;
  END IF;
  SELECT * INTO _y FROM public.use_schedule_years WHERE id = NEW.year_id FOR SHARE;
  IF _y.status IS DISTINCT FROM 'window_open' OR public.use_schedule_now() < _y.window_opens_at OR public.use_schedule_now() >= _y.window_closes_at THEN
    RAISE EXCEPTION 'The selection window is closed. Your list can no longer be changed.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.property_id <> _y.property_id THEN RAISE EXCEPTION 'That list belongs to another home.' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS use_schedule_preference_rules ON public.use_schedule_preferences;
CREATE TRIGGER use_schedule_preference_rules BEFORE INSERT OR UPDATE OR DELETE ON public.use_schedule_preferences
  FOR EACH ROW EXECUTE FUNCTION public.use_schedule_preference_rules();

-- Weeks of a published year, and the fact that it is published, change only inside the functions below.
CREATE OR REPLACE FUNCTION public.use_schedule_published_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _year uuid; _status text;
BEGIN
  IF current_setting('divieight.use_schedule_change', true) = 'on' OR (TG_OP = 'DELETE' AND pg_trigger_depth() > 1) THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_TABLE_NAME = 'use_schedule_years' THEN
    IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A use year is never deleted.' USING ERRCODE = 'check_violation'; END IF;
    _status := CASE WHEN TG_OP = 'UPDATE' AND OLD.status = 'published' THEN 'published' ELSE NEW.status END;
  ELSE
    _year := CASE WHEN TG_OP = 'DELETE' THEN OLD.year_id ELSE NEW.year_id END;
    SELECT status INTO _status FROM public.use_schedule_years WHERE id = _year;
    IF _status IS DISTINCT FROM 'published' AND TG_OP = 'UPDATE' THEN SELECT status INTO _status FROM public.use_schedule_years WHERE id = OLD.year_id; END IF;
  END IF;
  IF _status = 'published' THEN
    RAISE EXCEPTION 'A published schedule changes only by a recorded exchange, transfer or correction.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
DROP TRIGGER IF EXISTS use_schedule_published_guard ON public.use_schedule_weeks;
CREATE TRIGGER use_schedule_published_guard BEFORE INSERT OR UPDATE OR DELETE ON public.use_schedule_weeks
  FOR EACH ROW EXECUTE FUNCTION public.use_schedule_published_guard();
DROP TRIGGER IF EXISTS use_schedule_published_guard ON public.use_schedule_years;
CREATE TRIGGER use_schedule_published_guard BEFORE INSERT OR UPDATE OR DELETE ON public.use_schedule_years
  FOR EACH ROW EXECUTE FUNCTION public.use_schedule_published_guard();

-- History: a change is only added. A place's row can only be ended, once.
CREATE OR REPLACE FUNCTION public.use_schedule_history_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'use_schedule_places' THEN
    IF to_jsonb(OLD) ->> 'valid_to' IS NULL AND to_jsonb(NEW) ->> 'valid_to' IS NOT NULL AND to_jsonb(OLD) - 'valid_to' = to_jsonb(NEW) - 'valid_to' THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'The history of the Use Schedule is never changed or deleted.' USING ERRCODE = 'check_violation';
END;
$$;
DROP TRIGGER IF EXISTS use_schedule_history_guard ON public.use_schedule_changes;
CREATE TRIGGER use_schedule_history_guard BEFORE UPDATE OR DELETE ON public.use_schedule_changes
  FOR EACH ROW EXECUTE FUNCTION public.use_schedule_history_guard();
DROP TRIGGER IF EXISTS use_schedule_history_guard ON public.use_schedule_places;
CREATE TRIGGER use_schedule_history_guard BEFORE UPDATE OR DELETE ON public.use_schedule_places
  FOR EACH ROW EXECUTE FUNCTION public.use_schedule_history_guard();

-- ---------------------------------------------------------------------------------------------------------
-- 4. The eight places
-- ---------------------------------------------------------------------------------------------------------
-- _places: [{"place_number": 1, "share_number": 3, "owner_key": "..."}, ...], all eight, as the cap table has them.
-- Until the first window opens the order follows Priority Rank. After that a place only gets a new Owner when the one before holds fewer shares.
CREATE OR REPLACE FUNCTION public.set_use_schedule_places(_property uuid, _places jsonb, _reason text, _actor uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _fixed boolean; _changed integer; _at timestamptz := clock_timestamp();
BEGIN
  PERFORM 1 FROM public.properties WHERE id = _property FOR UPDATE;
  IF (SELECT count(*) FROM jsonb_to_recordset(_places) AS p(place_number integer, share_number integer, owner_key text)
       JOIN public.cap_table_entries c ON c.property_id = _property AND c.share_number = p.share_number
        AND p.owner_key = CASE WHEN c.holder_type = 'retained_seller' THEN 'seller:' || c.seller_id::text ELSE c.buyer_account_id::text END
      WHERE p.place_number BETWEEN 1 AND 8) <> 8
     OR (SELECT count(DISTINCT p.place_number) + count(DISTINCT p.share_number) FROM jsonb_to_recordset(_places) AS p(place_number integer, share_number integer)) <> 16 THEN
    RAISE EXCEPTION 'The eight places must match the eight shares and who holds them.' USING ERRCODE = 'check_violation';
  END IF;
  SELECT dates_locked_at IS NOT NULL INTO _fixed FROM public.use_schedule_settings WHERE property_id = _property;
  IF _fixed AND EXISTS (
    SELECT 1 FROM public.use_schedule_places o JOIN jsonb_to_recordset(_places) AS n(place_number integer, owner_key text) ON n.place_number = o.place_number
     WHERE o.property_id = _property AND o.valid_to IS NULL AND n.owner_key <> o.owner_key
       AND (SELECT count(*) FROM jsonb_to_recordset(_places) AS x(owner_key text) WHERE x.owner_key = o.owner_key)
        >= (SELECT count(*) FROM public.use_schedule_places x WHERE x.property_id = _property AND x.valid_to IS NULL AND x.owner_key = o.owner_key)) THEN
    RAISE EXCEPTION 'The selection order is fixed since the first window opened. An Owner keeps their place.' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.use_schedule_places o SET valid_to = _at FROM jsonb_to_recordset(_places) AS n(place_number integer, share_number integer, owner_key text)
   WHERE o.property_id = _property AND o.valid_to IS NULL AND n.place_number = o.place_number AND (n.share_number, n.owner_key) IS DISTINCT FROM (o.share_number, o.owner_key);
  INSERT INTO public.use_schedule_places (property_id, place_number, share_number, owner_key, valid_from, reason, created_by)
    SELECT _property, n.place_number, n.share_number, n.owner_key, _at, _reason, _actor FROM jsonb_to_recordset(_places) AS n(place_number integer, share_number integer, owner_key text)
     WHERE NOT EXISTS (SELECT 1 FROM public.use_schedule_places o WHERE o.property_id = _property AND o.valid_to IS NULL AND o.place_number = n.place_number);
  GET DIAGNOSTICS _changed = ROW_COUNT;
  IF _changed > 0 THEN PERFORM public.use_schedule_audit(_actor, 'use_schedule.places_set', _property, jsonb_build_object('places', _places, 'reason', _reason)); END IF;
  RETURN _changed;
END;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 5. The selection window
-- ---------------------------------------------------------------------------------------------------------
-- Saves the dates and window of a year that has not opened. An open window can only be made longer.
CREATE OR REPLACE FUNCTION public.set_use_schedule_window(_property uuid, _number integer, _start date, _end date, _opens timestamptz, _closes timestamptz, _actor uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _y public.use_schedule_years%ROWTYPE; _tz text;
BEGIN
  SELECT time_zone INTO _tz FROM public.use_schedule_settings WHERE property_id = _property FOR UPDATE;
  IF _tz IS NULL THEN RAISE EXCEPTION 'The time zone of the home is missing.' USING ERRCODE = 'check_violation'; END IF;
  IF _opens IS NULL OR _closes IS NULL OR _closes <= _opens OR _closes <= public.use_schedule_now() THEN RAISE EXCEPTION 'The window must close after it opens, and in the future.' USING ERRCODE = 'check_violation'; END IF;
  IF _closes >= (_start + time '16:00') AT TIME ZONE _tz THEN RAISE EXCEPTION 'The window must close before the use year begins.' USING ERRCODE = 'check_violation'; END IF;
  SELECT * INTO _y FROM public.use_schedule_years WHERE property_id = _property AND year_number = _number FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.use_schedule_years (property_id, year_number, start_date, end_date, window_opens_at, window_closes_at)
      VALUES (_property, _number, _start, _end, _opens, _closes) RETURNING * INTO _y;
  ELSIF _y.status = 'preparing' THEN
    UPDATE public.use_schedule_years SET start_date = _start, end_date = _end, window_opens_at = _opens, window_closes_at = _closes WHERE id = _y.id;
  ELSIF _y.status = 'window_open' AND public.use_schedule_now() < _y.window_closes_at AND _closes > _y.window_closes_at AND (_start, _end) = (_y.start_date, _y.end_date) THEN
    UPDATE public.use_schedule_years SET window_closes_at = _closes WHERE id = _y.id;
  ELSE
    RAISE EXCEPTION 'This window has opened. While it is open, its closing time can only be moved later.' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM public.use_schedule_audit(_actor, 'use_schedule.window_set', _property, jsonb_build_object('year_id', _y.id, 'year_number', _number, 'opens_at', _opens, 'closes_at', _closes, 'before_closes_at', _y.window_closes_at));
  RETURN _y.id;
END;
$$;

-- Opens a window whose time has come. The second of two calls gets 'already'. The selection order of the year is saved here (C.6: it turns one place a year).
CREATE OR REPLACE FUNCTION public.open_use_schedule_window(_year uuid, _actor uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _y public.use_schedule_years%ROWTYPE; _s public.use_schedule_settings%ROWTYPE; _before public.use_schedule_years%ROWTYPE; _order integer[];
BEGIN
  SELECT * INTO _y FROM public.use_schedule_years WHERE id = _year FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That use year does not exist.' USING ERRCODE = 'check_violation'; END IF;
  IF _y.status <> 'preparing' THEN RETURN 'already'; END IF;
  SELECT * INTO _s FROM public.use_schedule_settings WHERE property_id = _y.property_id FOR UPDATE;
  IF _s.spring_date IS NULL OR _s.fall_date IS NULL OR _s.time_zone IS NULL THEN RAISE EXCEPTION 'The off-season dates or the time zone are missing.' USING ERRCODE = 'check_violation'; END IF;
  IF _y.window_opens_at IS NULL OR public.use_schedule_now() < _y.window_opens_at THEN RAISE EXCEPTION 'It is not time to open this window yet.' USING ERRCODE = 'check_violation'; END IF;
  IF public.use_schedule_now() >= _y.window_closes_at THEN RAISE EXCEPTION 'The closing time of this window has passed.' USING ERRCODE = 'check_violation'; END IF;
  IF (SELECT count(*) FROM public.use_schedule_places WHERE property_id = _y.property_id AND valid_to IS NULL) <> 8 THEN
    RAISE EXCEPTION 'All eight places need an Owner before the window can open.' USING ERRCODE = 'check_violation';
  END IF;
  IF _y.year_number > 1 THEN
    SELECT * INTO _before FROM public.use_schedule_years WHERE property_id = _y.property_id AND year_number = _y.year_number - 1;
    IF _before.status IS DISTINCT FROM 'published' OR _before.end_date <> _y.start_date THEN
      RAISE EXCEPTION 'The schedule of the year before has to be published first, and end where this one begins.' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  SELECT array_agg((_y.year_number - 1 + i) % 8 + 1 ORDER BY i) INTO _order FROM generate_series(0, 7) i;
  UPDATE public.use_schedule_years SET status = 'window_open', window_opened_at = public.use_schedule_now(), selection_order = _order WHERE id = _y.id;
  UPDATE public.use_schedule_settings SET dates_locked_at = COALESCE(dates_locked_at, public.use_schedule_now()) WHERE property_id = _y.property_id;
  PERFORM public.use_schedule_audit(_actor, 'use_schedule.window_opened', _y.property_id, jsonb_build_object('year_id', _y.id, 'year_number', _y.year_number, 'selection_order', to_jsonb(_order), 'closes_at', _y.window_closes_at));
  RETURN 'opened';
END;
$$;

-- An Owner's list for one of their places. The caller is the person who is signed in; either login of an account may save, and the last save counts.
CREATE OR REPLACE FUNCTION public.save_holiday_list(_year uuid, _place integer, _ranking text[], _user uuid)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _property uuid; _at timestamptz;
BEGIN
  SELECT property_id INTO _property FROM public.use_schedule_years WHERE id = _year FOR SHARE;
  IF NOT EXISTS (SELECT 1 FROM public.use_schedule_places p WHERE p.property_id = _property AND p.place_number = _place AND p.valid_to IS NULL AND public.is_own_holder_key(_user, p.owner_key)) THEN
    RAISE EXCEPTION 'That is not your place in the selection order.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF public.use_schedule_holiday_list(_ranking) IS NOT TRUE THEN RAISE EXCEPTION 'List at least one of the eight holidays, each only once.' USING ERRCODE = 'check_violation'; END IF;
  _at := public.use_schedule_now();
  INSERT INTO public.use_schedule_preferences (year_id, property_id, place_number, ranking, submitted_by, submitted_at, updated_at)
    VALUES (_year, _property, _place, _ranking, _user, _at, _at)
    ON CONFLICT (year_id, place_number) DO UPDATE SET ranking = EXCLUDED.ranking, submitted_by = EXCLUDED.submitted_by, updated_at = EXCLUDED.updated_at;
  -- The list itself stays out of the log: nobody reads it before the window closes.
  PERFORM public.use_schedule_audit(_user, 'use_schedule.list_saved', _property, jsonb_build_object('year_id', _year, 'place_number', _place, 'holidays_listed', cardinality(_ranking)));
  RETURN _at;
END;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 6. Draft, publish, change
-- ---------------------------------------------------------------------------------------------------------
-- Year 1 moves when the closing date does. Before there is a draft only the dates move; the lists stay.
CREATE OR REPLACE FUNCTION public.move_use_schedule_year(_year uuid, _start date, _end date, _actor uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _y public.use_schedule_years%ROWTYPE;
BEGIN
  SELECT * INTO _y FROM public.use_schedule_years WHERE id = _year FOR UPDATE;
  IF _y.year_number IS DISTINCT FROM 1 OR _y.status NOT IN ('preparing', 'window_open') THEN RAISE EXCEPTION 'Only year 1 moves, and only before its draft is made.' USING ERRCODE = 'check_violation'; END IF;
  IF (_start, _end) = (_y.start_date, _y.end_date) THEN RETURN; END IF;
  UPDATE public.use_schedule_years SET start_date = _start, end_date = _end WHERE id = _year;
  PERFORM public.use_schedule_audit(_actor, 'use_schedule.dates_moved', _y.property_id, jsonb_build_object('year_id', _year, 'from', _y.start_date, 'to', _start));
END;
$$;

CREATE OR REPLACE FUNCTION public.use_schedule_weeks_json(_year uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('week_id', id, 'week_number', week_number, 'start_date', start_date, 'kind', kind, 'holiday', holiday, 'place_number', place_number, 'owner_key', owner_key) ORDER BY week_number), '[]'::jsonb)
    FROM public.use_schedule_weeks WHERE year_id = _year;
$$;

-- Saves a whole draft at once. _version is the draft the caller started from: when it moved on, nothing is saved and the answer is 'stale'.
-- A published year becomes a draft again only when it is year 1, its dates change, and no later year has begun. The old schedule is kept in the change log.
CREATE OR REPLACE FUNCTION public.save_use_schedule_draft(_year uuid, _version integer, _start date, _end date, _weeks jsonb, _reasons jsonb, _log jsonb, _reason text, _actor uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _y public.use_schedule_years%ROWTYPE; _old jsonb; _status text := CASE WHEN jsonb_array_length(COALESCE(_reasons, '[]'::jsonb)) = 0 THEN 'draft' ELSE 'needs_review' END;
BEGIN
  SELECT * INTO _y FROM public.use_schedule_years WHERE id = _year FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That use year does not exist.' USING ERRCODE = 'check_violation'; END IF;
  IF _y.draft_version <> _version THEN RETURN 'stale'; END IF;
  IF _y.status = 'preparing' OR (_y.status = 'window_open' AND public.use_schedule_now() < _y.window_closes_at) THEN
    RAISE EXCEPTION 'The draft is made after the selection window closes.' USING ERRCODE = 'check_violation';
  END IF;
  IF (_start, _end) IS DISTINCT FROM (_y.start_date, _y.end_date) AND _y.year_number <> 1 THEN RAISE EXCEPTION 'Only the dates of year 1 can move.' USING ERRCODE = 'check_violation'; END IF;
  IF _y.status = 'published' THEN
    IF _start = _y.start_date OR EXISTS (SELECT 1 FROM public.use_schedule_years WHERE property_id = _y.property_id AND year_number > 1 AND status <> 'preparing') THEN
      RAISE EXCEPTION 'A published schedule changes only by a recorded exchange, transfer or correction.' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  _old := public.use_schedule_weeks_json(_year);
  PERFORM set_config('divieight.use_schedule_change', 'on', true);
  DELETE FROM public.use_schedule_weeks WHERE year_id = _year;
  INSERT INTO public.use_schedule_weeks (year_id, property_id, week_number, start_date, end_date, kind, holiday, label, place_number, owner_key)
    SELECT _year, _y.property_id, w.week_number, w.start_date, w.start_date + 7, w.kind, w.holiday, w.label, w.place_number, w.owner_key
      FROM jsonb_to_recordset(_weeks) AS w(week_number integer, start_date date, kind text, holiday text, label text, place_number integer, owner_key text);
  UPDATE public.use_schedule_years SET status = _status, start_date = _start, end_date = _end, review_reasons = COALESCE(_reasons, '[]'::jsonb), allocation_log = COALESCE(_log, '[]'::jsonb),
    draft_version = draft_version + 1, drafted_at = public.use_schedule_now(), published_at = NULL, published_by = NULL, published_with_problem_reason = NULL WHERE id = _year;
  IF _y.status = 'published' THEN
    INSERT INTO public.use_schedule_changes (property_id, year_id, kind, before, after, reason, changed_by)
      VALUES (_y.property_id, _year, 'rebuild', _old, public.use_schedule_weeks_json(_year), COALESCE(NULLIF(btrim(_reason), ''), 'The closing date changed.'), _actor);
  END IF;
  PERFORM set_config('divieight.use_schedule_change', '', true);
  PERFORM public.use_schedule_audit(_actor, 'use_schedule.draft_saved', _y.property_id, jsonb_build_object('year_id', _year, 'year_number', _y.year_number, 'status', _status, 'before_status', _y.status, 'version', _version + 1, 'reason', _reason, 'problems', COALESCE(_reasons, '[]'::jsonb)));
  RETURN _status;
END;
$$;

-- What stops a year from being published. "hard" is never allowed; the rest needs a written reason from the Administrator.
CREATE OR REPLACE FUNCTION public.use_schedule_problems(_year uuid)
RETURNS TABLE (hard boolean, problem text) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE _y public.use_schedule_years%ROWTYPE; _last text;
BEGIN
  SELECT * INTO _y FROM public.use_schedule_years WHERE id = _year;
  IF (SELECT count(*) FROM public.use_schedule_weeks w WHERE w.year_id = _year AND w.start_date = _y.start_date + (w.week_number - 1) * 7) <> _y.week_count
     OR (SELECT count(*) FROM public.use_schedule_weeks w WHERE w.year_id = _year) <> _y.week_count THEN
    RETURN QUERY SELECT true, 'The schedule does not have every week of the use year.'; END IF;
  IF EXISTS (SELECT 1 FROM public.use_schedule_weeks w WHERE w.year_id = _year AND w.kind <> 'set_aside' AND w.owner_key IS NULL) THEN RETURN QUERY SELECT true, 'A week has no Owner.'; END IF;
  IF (SELECT count(*) FROM public.use_schedule_weeks w WHERE w.year_id = _year AND w.kind = 'set_aside') <> _y.week_count - 48 THEN RETURN QUERY SELECT true, 'The number of set-aside weeks is wrong.'; END IF;
  IF (SELECT count(DISTINCT w.holiday) FROM public.use_schedule_weeks w WHERE w.year_id = _year) <> 8
     OR EXISTS (SELECT 1 FROM generate_series(1, 8) n WHERE (SELECT count(*) FROM public.use_schedule_weeks w WHERE w.year_id = _year AND w.place_number = n AND w.kind = 'holiday') <> 1
       OR (SELECT count(*) FROM public.use_schedule_weeks w WHERE w.year_id = _year AND w.place_number = n AND w.kind = 'open') <> 5) THEN
    RETURN QUERY SELECT true, 'Every share needs one holiday week and five open weeks.'; END IF;
  IF EXISTS (SELECT 1 FROM public.use_schedule_weeks w LEFT JOIN public.use_schedule_places p ON p.property_id = w.property_id AND p.place_number = w.place_number AND p.valid_to IS NULL
      WHERE w.year_id = _year AND w.owner_key IS NOT NULL AND p.owner_key IS DISTINCT FROM w.owner_key) THEN
    RETURN QUERY SELECT true, 'A share has changed hands since the draft was made. Make the draft again.'; END IF;
  SELECT w.owner_key INTO _last FROM public.use_schedule_weeks w JOIN public.use_schedule_years y ON y.id = w.year_id
    WHERE y.property_id = _y.property_id AND y.year_number = _y.year_number - 1 ORDER BY w.week_number DESC LIMIT 1;
  IF EXISTS (SELECT 1 FROM (SELECT w.owner_key AS o, lag(w.owner_key, 1, CASE WHEN w.week_number = 1 THEN _last END) OVER (ORDER BY w.week_number) AS b FROM public.use_schedule_weeks w WHERE w.year_id = _year) x WHERE x.o = x.b) THEN
    RETURN QUERY SELECT false, 'An Owner has two weeks in a row.'; END IF;
  IF EXISTS (SELECT 1 FROM (SELECT w.owner_key, count(DISTINCT (extract(month FROM w.start_date)::integer % 12) / 3) AS seasons FROM public.use_schedule_weeks w WHERE w.year_id = _year AND w.owner_key IS NOT NULL GROUP BY 1) s WHERE s.seasons < 4) THEN
    RETURN QUERY SELECT false, 'An Owner has no week in one of the seasons.'; END IF;
END;
$$;

-- All of it or nothing. Two people publishing together: the second gets 'already'.
CREATE OR REPLACE FUNCTION public.publish_use_schedule(_year uuid, _version integer, _actor uuid, _problem_reason text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _y public.use_schedule_years%ROWTYPE; _hard text; _soft text; _reason text := NULLIF(btrim(_problem_reason), '');
BEGIN
  IF _actor IS NULL THEN RAISE EXCEPTION 'A person has to publish the schedule.' USING ERRCODE = 'check_violation'; END IF;
  SELECT * INTO _y FROM public.use_schedule_years WHERE id = _year FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That use year does not exist.' USING ERRCODE = 'check_violation'; END IF;
  IF _y.status = 'published' THEN RETURN 'already'; END IF;
  IF _y.draft_version <> _version THEN RETURN 'stale'; END IF;
  IF _y.status NOT IN ('draft', 'needs_review') THEN RAISE EXCEPTION 'There is no draft to publish.' USING ERRCODE = 'check_violation'; END IF;
  SELECT string_agg(problem, ' ') FILTER (WHERE hard), string_agg(problem, ' ') FILTER (WHERE NOT hard) INTO _hard, _soft FROM public.use_schedule_problems(_year);
  IF _hard IS NOT NULL THEN RAISE EXCEPTION '%', _hard USING ERRCODE = 'check_violation'; END IF;
  IF (_soft IS NOT NULL OR _y.status = 'needs_review') AND _reason IS NULL THEN
    RAISE EXCEPTION '% Fix it, or give a written reason.', COALESCE(_soft, 'This draft needs review.') USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('divieight.use_schedule_change', 'on', true);
  UPDATE public.use_schedule_years SET status = 'published', published_at = public.use_schedule_now(), published_by = _actor,
    published_with_problem_reason = CASE WHEN _soft IS NOT NULL OR _y.status = 'needs_review' THEN _reason END WHERE id = _year;
  PERFORM set_config('divieight.use_schedule_change', '', true);
  PERFORM public.use_schedule_audit(_actor, 'use_schedule.published', _y.property_id, jsonb_build_object('year_id', _year, 'year_number', _y.year_number, 'version', _version, 'problem', _soft, 'reason', _reason));
  RETURN 'published';
END;
$$;

-- The only way to change weeks after publishing. _changes: [{"week_id", "from_owner_key", "place_number", "owner_key"}, ...], all or none.
-- Whether the Owners agreed is the server's to check; here the weeks must be published, not set aside, and still belong to whom the caller thinks.
CREATE OR REPLACE FUNCTION public.change_published_weeks(_property uuid, _kind text, _changes jsonb, _reason text, _actor uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _c record; _w public.use_schedule_weeks%ROWTYPE; _before jsonb := '[]'::jsonb; _after jsonb := '[]'::jsonb; _years uuid[] := '{}'; _id uuid;
BEGIN
  IF _kind NOT IN ('exchange', 'gift', 'transfer', 'correction') THEN RAISE EXCEPTION 'Unknown kind of change.' USING ERRCODE = 'check_violation'; END IF;
  IF NULLIF(btrim(_reason), '') IS NULL THEN RAISE EXCEPTION 'Give a reason for the change.' USING ERRCODE = 'check_violation'; END IF;
  IF COALESCE(jsonb_array_length(_changes), 0) = 0 THEN RAISE EXCEPTION 'No week was named.' USING ERRCODE = 'check_violation'; END IF;
  PERFORM 1 FROM public.use_schedule_years WHERE property_id = _property ORDER BY year_number FOR UPDATE;
  PERFORM set_config('divieight.use_schedule_change', 'on', true);
  FOR _c IN SELECT * FROM jsonb_to_recordset(_changes) AS c(week_id uuid, from_owner_key text, place_number integer, owner_key text) LOOP
    SELECT w.* INTO _w FROM public.use_schedule_weeks w JOIN public.use_schedule_years y ON y.id = w.year_id WHERE w.id = _c.week_id AND w.property_id = _property AND y.status = 'published';
    IF NOT FOUND THEN RAISE EXCEPTION 'That week is not in a published schedule of this home.' USING ERRCODE = 'check_violation'; END IF;
    IF _w.kind = 'set_aside' THEN RAISE EXCEPTION 'A set-aside week cannot be given to an Owner.' USING ERRCODE = 'check_violation'; END IF;
    IF _w.owner_key IS DISTINCT FROM _c.from_owner_key THEN RAISE EXCEPTION 'The week of % belongs to someone else now.', _w.start_date USING ERRCODE = 'check_violation'; END IF;
    IF _c.owner_key IS NULL OR _c.place_number IS NULL THEN RAISE EXCEPTION 'Every week needs an Owner.' USING ERRCODE = 'check_violation'; END IF;
    UPDATE public.use_schedule_weeks SET owner_key = _c.owner_key, place_number = _c.place_number WHERE id = _w.id;
    _before := _before || jsonb_build_object('week_id', _w.id, 'week_number', _w.week_number, 'start_date', _w.start_date, 'place_number', _w.place_number, 'owner_key', _w.owner_key);
    _after := _after || jsonb_build_object('week_id', _w.id, 'week_number', _w.week_number, 'start_date', _w.start_date, 'place_number', _c.place_number, 'owner_key', _c.owner_key);
    _years := _years || _w.year_id;
  END LOOP;
  PERFORM set_config('divieight.use_schedule_change', '', true);
  -- An exchange can reach over two years; then the row names no single one.
  INSERT INTO public.use_schedule_changes (property_id, year_id, kind, before, after, reason, changed_by)
    VALUES (_property, CASE WHEN (SELECT count(DISTINCT y) FROM unnest(_years) y) = 1 THEN _years[1] END, _kind, _before, _after, btrim(_reason), _actor) RETURNING id INTO _id;
  PERFORM public.use_schedule_audit(_actor, 'use_schedule.weeks_changed', _property, jsonb_build_object('change_id', _id, 'kind', _kind, 'before', _before, 'after', _after, 'reason', btrim(_reason)));
  RETURN _id;
END;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 7. Who may read and call what
-- ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.use_schedule_is_published(_year uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.use_schedule_years WHERE id = _year AND status = 'published');
$$;
CREATE OR REPLACE FUNCTION public.use_schedule_window_is_over(_year uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.use_schedule_years WHERE id = _year AND window_opened_at IS NOT NULL AND public.use_schedule_now() >= window_closes_at);
$$;
CREATE OR REPLACE FUNCTION public.is_my_use_schedule_place(_property uuid, _place integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.use_schedule_places WHERE property_id = _property AND place_number = _place AND valid_to IS NULL AND public.is_own_holder_key(auth.uid(), owner_key));
$$;

ALTER TABLE public.use_schedule_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.use_schedule_places ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.use_schedule_years ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.use_schedule_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.use_schedule_weeks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.use_schedule_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.use_schedule_notices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.use_schedule_settings, public.use_schedule_places, public.use_schedule_years, public.use_schedule_preferences, public.use_schedule_weeks, public.use_schedule_changes, public.use_schedule_notices
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.use_schedule_settings, public.use_schedule_places, public.use_schedule_years, public.use_schedule_preferences, public.use_schedule_weeks, public.use_schedule_changes, public.use_schedule_notices TO service_role;
GRANT INSERT, UPDATE ON public.use_schedule_settings, public.use_schedule_notices TO service_role;
GRANT UPDATE (reminder_sent_at) ON public.use_schedule_years TO service_role;

-- Owners: the off-season dates, not the property manager or the compensation. The reasons for a review name other Owners, so they stay with the server.
GRANT SELECT (property_id, spring_date, fall_date, time_zone) ON public.use_schedule_settings TO authenticated;
GRANT SELECT (id, property_id, year_number, start_date, end_date, week_count, status, window_opens_at, window_closes_at, published_at) ON public.use_schedule_years TO authenticated;
GRANT SELECT ON public.use_schedule_weeks, public.use_schedule_preferences TO authenticated;

DROP POLICY IF EXISTS "Owners read the off-season dates" ON public.use_schedule_settings;
CREATE POLICY "Owners read the off-season dates" ON public.use_schedule_settings FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.is_property_owner(auth.uid(), property_id));
DROP POLICY IF EXISTS "Owners read the use years" ON public.use_schedule_years;
CREATE POLICY "Owners read the use years" ON public.use_schedule_years FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.is_property_owner(auth.uid(), property_id));
DROP POLICY IF EXISTS "Owners read published weeks" ON public.use_schedule_weeks;
CREATE POLICY "Owners read published weeks" ON public.use_schedule_weeks FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR (public.use_schedule_is_published(year_id) AND public.is_property_owner(auth.uid(), property_id)));
-- Not even the admin reads a list while the window is open.
DROP POLICY IF EXISTS "Owners read their own list" ON public.use_schedule_preferences;
CREATE POLICY "Owners read their own list" ON public.use_schedule_preferences FOR SELECT TO authenticated
  USING (public.is_my_use_schedule_place(property_id, place_number) OR (public.has_role(auth.uid(), 'admin') AND public.use_schedule_window_is_over(year_id)));

REVOKE ALL ON FUNCTION public.use_schedule_audit(uuid, text, uuid, jsonb), public.set_use_schedule_places(uuid, jsonb, text, uuid), public.set_use_schedule_window(uuid, integer, date, date, timestamptz, timestamptz, uuid),
  public.open_use_schedule_window(uuid, uuid), public.save_holiday_list(uuid, integer, text[], uuid), public.move_use_schedule_year(uuid, date, date, uuid), public.use_schedule_weeks_json(uuid),
  public.save_use_schedule_draft(uuid, integer, date, date, jsonb, jsonb, jsonb, text, uuid), public.use_schedule_problems(uuid), public.publish_use_schedule(uuid, integer, uuid, text),
  public.change_published_weeks(uuid, text, jsonb, text, uuid), public.use_schedule_is_published(uuid), public.use_schedule_window_is_over(uuid), public.is_my_use_schedule_place(uuid, integer),
  public.use_schedule_settings_rules(), public.use_schedule_preference_rules(), public.use_schedule_published_guard(), public.use_schedule_history_guard() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_use_schedule_places(uuid, jsonb, text, uuid), public.set_use_schedule_window(uuid, integer, date, date, timestamptz, timestamptz, uuid),
  public.open_use_schedule_window(uuid, uuid), public.save_holiday_list(uuid, integer, text[], uuid), public.move_use_schedule_year(uuid, date, date, uuid),
  public.save_use_schedule_draft(uuid, integer, date, date, jsonb, jsonb, jsonb, text, uuid), public.use_schedule_problems(uuid), public.publish_use_schedule(uuid, integer, uuid, text),
  public.change_published_weeks(uuid, text, jsonb, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.use_schedule_now(), public.use_schedule_month_day(text), public.use_schedule_holiday_list(text[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.use_schedule_is_published(uuid), public.use_schedule_window_is_over(uuid), public.is_my_use_schedule_place(uuid, integer) TO authenticated, service_role;

DO $$ BEGIN
  IF to_regprocedure('public.audit_row_change()') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS audit_row_change_use_schedule_settings ON public.use_schedule_settings;
    CREATE TRIGGER audit_row_change_use_schedule_settings AFTER INSERT OR UPDATE OR DELETE ON public.use_schedule_settings
      FOR EACH ROW EXECUTE FUNCTION public.audit_row_change('false', 'property_id', 'spring_date,fall_date,time_zone,closing_date,closing_is_final,year_one_start,administrator_compensation_cents');
    DROP TRIGGER IF EXISTS audit_row_change_use_schedule_years ON public.use_schedule_years;
    CREATE TRIGGER audit_row_change_use_schedule_years AFTER INSERT OR UPDATE OR DELETE ON public.use_schedule_years
      FOR EACH ROW EXECUTE FUNCTION public.audit_row_change('false', 'id', 'property_id,year_number,status,start_date');
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

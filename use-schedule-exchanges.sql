-- Exchanges, gifts and share transfers in the Use Schedule (Exhibit C.10; Operating Agreement 11.a), and the end of the earlier calendar.
--
-- Run after: use-schedule.sql, use-calendar.sql and owner-llc.sql, once the code that goes with it is live. Safe to re-run.
--
-- What it adds:
--   use_schedule_exchanges               one row per exchange or gift: asked, agreed by both, recorded. Rows are never deleted.
--   ask / answer / record functions      nothing moves until both Owners have agreed and the Administrator records it.
--   move_transferred_weeks(...)          after a sale the weeks that have not begun go to the new Owner of the place (C.10(c)).
-- What it ends: week picking in the earlier calendar. Its tables stay, only to read, and its job stops.

CREATE TABLE IF NOT EXISTS public.use_schedule_exchanges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('exchange', 'gift')),
  -- Empty when the schedule was made again after a new closing date; the first day stays here.
  week_id uuid REFERENCES public.use_schedule_weeks(id) ON DELETE SET NULL,
  week_start date NOT NULL,
  from_owner_key text NOT NULL,
  -- Empty for a gift.
  other_week_id uuid REFERENCES public.use_schedule_weeks(id) ON DELETE SET NULL,
  other_week_start date,
  to_owner_key text NOT NULL,
  note text CHECK (char_length(note) <= 500),
  status text NOT NULL DEFAULT 'asked' CHECK (status IN ('asked', 'agreed', 'declined', 'withdrawn', 'recorded')),
  asked_by uuid,
  asked_at timestamptz NOT NULL DEFAULT now(),
  answered_by uuid,
  answered_at timestamptz,
  -- How the Administrator knows that both agreed, when they did not both agree here.
  confirmation text,
  recorded_by uuid,
  recorded_at timestamptz,
  change_id uuid REFERENCES public.use_schedule_changes(id) ON DELETE CASCADE,
  CHECK ((kind = 'gift') = (other_week_start IS NULL)),
  CHECK (from_owner_key <> to_owner_key)
);
CREATE INDEX IF NOT EXISTS use_schedule_exchanges_property_idx ON public.use_schedule_exchanges (property_id, asked_at DESC);
CREATE INDEX IF NOT EXISTS use_schedule_exchanges_other_week_idx ON public.use_schedule_exchanges (other_week_id);
CREATE INDEX IF NOT EXISTS use_schedule_exchanges_change_idx ON public.use_schedule_exchanges (change_id);
-- One open request for a week at a time.
CREATE UNIQUE INDEX IF NOT EXISTS use_schedule_exchanges_one_open ON public.use_schedule_exchanges (week_id) WHERE status IN ('asked', 'agreed');

CREATE OR REPLACE FUNCTION public.use_schedule_exchanges_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'An exchange is never deleted.' USING ERRCODE = 'check_violation';
  END IF;
  -- A week that is made again ends the request.
  IF pg_trigger_depth() > 1 AND to_jsonb(NEW) - 'week_id' - 'other_week_id' = to_jsonb(OLD) - 'week_id' - 'other_week_id' THEN
    IF OLD.status IN ('asked', 'agreed') THEN NEW.status := 'withdrawn'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('declined', 'withdrawn', 'recorded') THEN RAISE EXCEPTION 'This exchange is finished.' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS use_schedule_exchanges_history ON public.use_schedule_exchanges;
CREATE TRIGGER use_schedule_exchanges_history BEFORE UPDATE OR DELETE ON public.use_schedule_exchanges FOR EACH ROW EXECUTE FUNCTION public.use_schedule_exchanges_guard();

CREATE OR REPLACE FUNCTION public.use_week_start(_week uuid)
RETURNS date LANGUAGE sql STABLE SET search_path = public AS $$ SELECT start_date FROM public.use_schedule_weeks WHERE id = _week $$;

-- As in use-schedule.sql, with the requests and answers of Owners.
CREATE OR REPLACE FUNCTION public.use_schedule_audit(_actor uuid, _action text, _property uuid, _meta jsonb)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.audit_log (actor_id, actor_type, action_type, entity_type, entity_id, metadata)
    VALUES (_actor, CASE WHEN _actor IS NULL THEN 'system' WHEN _action IN ('use_schedule.list_saved', 'use_schedule.exchange_asked', 'use_schedule.exchange_answered') THEN 'owner' ELSE 'admin' END, _action, 'use_schedule', _property::text, _meta);
$$;

-- One week that is given away: published, not begun, not set aside, and still of this Owner. Returns its place.
CREATE OR REPLACE FUNCTION public.exchangeable_week(_property uuid, _week uuid, _owner text)
RETURNS integer LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE _w public.use_schedule_weeks%ROWTYPE; _zone text;
BEGIN
  SELECT w.* INTO _w FROM public.use_schedule_weeks w JOIN public.use_schedule_years y ON y.id = w.year_id WHERE w.id = _week AND w.property_id = _property AND y.status = 'published';
  IF NOT FOUND THEN RAISE EXCEPTION 'That week is not in a published schedule of this home.' USING ERRCODE = 'check_violation'; END IF;
  IF _w.kind = 'set_aside' THEN RAISE EXCEPTION 'A set-aside week cannot be exchanged.' USING ERRCODE = 'check_violation'; END IF;
  SELECT time_zone INTO _zone FROM public.use_schedule_settings WHERE property_id = _property;
  IF public.use_schedule_now() >= (_w.start_date + time '16:00') AT TIME ZONE _zone THEN RAISE EXCEPTION 'The week of % has already begun.', _w.start_date USING ERRCODE = 'check_violation'; END IF;
  IF _w.owner_key IS DISTINCT FROM _owner THEN RAISE EXCEPTION 'The week of % belongs to someone else now.', _w.start_date USING ERRCODE = 'check_violation'; END IF;
  RETURN _w.place_number;
END;
$$;

CREATE OR REPLACE FUNCTION public.ask_use_schedule_exchange(_property uuid, _week uuid, _other_week uuid, _to text, _note text, _user uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _from text; _id uuid;
BEGIN
  SELECT owner_key INTO _from FROM public.use_schedule_weeks WHERE id = _week AND property_id = _property;
  IF _from IS NULL OR NOT public.is_own_holder_key(_user, _from) THEN RAISE EXCEPTION 'That is not your week.' USING ERRCODE = 'check_violation'; END IF;
  PERFORM public.exchangeable_week(_property, _week, _from);
  IF _other_week IS NOT NULL THEN PERFORM public.exchangeable_week(_property, _other_week, _to); END IF;
  IF _from = _to OR NOT EXISTS (SELECT 1 FROM public.use_schedule_places WHERE property_id = _property AND valid_to IS NULL AND owner_key = _to) THEN
    RAISE EXCEPTION 'Choose another Owner of this home.' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO public.use_schedule_exchanges (property_id, kind, week_id, week_start, from_owner_key, other_week_id, other_week_start, to_owner_key, note, asked_by)
    VALUES (_property, CASE WHEN _other_week IS NULL THEN 'gift' ELSE 'exchange' END, _week, public.use_week_start(_week), _from, _other_week, public.use_week_start(_other_week), _to, NULLIF(btrim(_note), ''), _user) RETURNING id INTO _id;
  PERFORM public.use_schedule_audit(_user, 'use_schedule.exchange_asked', _property, jsonb_build_object('exchange_id', _id, 'week_id', _week, 'other_week_id', _other_week));
  RETURN _id;
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'You already asked for this week. Withdraw that request first.' USING ERRCODE = 'check_violation';
END;
$$;

-- The other Owner agrees or declines; the Owner who asked can withdraw until it is recorded.
CREATE OR REPLACE FUNCTION public.answer_use_schedule_exchange(_id uuid, _answer text, _user uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _e public.use_schedule_exchanges%ROWTYPE;
BEGIN
  SELECT * INTO _e FROM public.use_schedule_exchanges WHERE id = _id FOR UPDATE;
  IF NOT FOUND OR _answer NOT IN ('agreed', 'declined', 'withdrawn')
     OR NOT public.is_own_holder_key(_user, CASE WHEN _answer = 'withdrawn' THEN _e.from_owner_key ELSE _e.to_owner_key END) THEN
    RAISE EXCEPTION 'You can''t answer this request.' USING ERRCODE = 'check_violation';
  END IF;
  IF _e.status = _answer THEN RETURN; END IF;
  -- The other Owner can still change an agreement to a no while nothing is recorded.
  IF _e.status NOT IN ('asked', 'agreed') THEN RAISE EXCEPTION 'This request is already finished.' USING ERRCODE = 'check_violation'; END IF;
  IF _answer = 'agreed' THEN
    PERFORM public.exchangeable_week(_e.property_id, _e.week_id, _e.from_owner_key);
    IF _e.other_week_id IS NOT NULL THEN PERFORM public.exchangeable_week(_e.property_id, _e.other_week_id, _e.to_owner_key); END IF;
  END IF;
  UPDATE public.use_schedule_exchanges SET status = _answer, answered_by = _user, answered_at = now() WHERE id = _id;
  PERFORM public.use_schedule_audit(_user, 'use_schedule.exchange_answered', _e.property_id, jsonb_build_object('exchange_id', _id, 'answer', _answer));
END;
$$;

-- The Administrator records an exchange both agreed to. With _id: a request made here. Without: one agreed elsewhere, and then the words on how it was confirmed are needed.
CREATE OR REPLACE FUNCTION public.record_use_schedule_exchange(_id uuid, _property uuid, _week uuid, _other_week uuid, _to text, _confirmation text, _actor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _e public.use_schedule_exchanges%ROWTYPE; _from text; _place integer; _other_place integer; _change uuid; _how text := NULLIF(btrim(_confirmation), '');
BEGIN
  IF _actor IS NULL OR NOT public.has_role(_actor, 'admin') THEN RAISE EXCEPTION 'Only the Administrator records an exchange.' USING ERRCODE = 'check_violation'; END IF;
  -- Two exchanges with the same week go one after the other.
  PERFORM 1 FROM public.use_schedule_years WHERE property_id = _property ORDER BY year_number FOR UPDATE;
  IF _id IS NOT NULL THEN
    SELECT * INTO _e FROM public.use_schedule_exchanges WHERE id = _id AND property_id = _property FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'That request does not exist.' USING ERRCODE = 'check_violation'; END IF;
    IF _e.status = 'recorded' THEN RETURN jsonb_build_object('result', 'already', 'id', _id); END IF;
    IF _e.status NOT IN ('asked', 'agreed') THEN RAISE EXCEPTION 'This request is already finished.' USING ERRCODE = 'check_violation'; END IF;
    _week := _e.week_id; _other_week := _e.other_week_id; _to := _e.to_owner_key; _from := _e.from_owner_key;
  ELSE
    SELECT owner_key INTO _from FROM public.use_schedule_weeks WHERE id = _week AND property_id = _property;
  END IF;
  IF _e.status IS DISTINCT FROM 'agreed' AND _how IS NULL THEN RAISE EXCEPTION 'Both Owners have to agree first. If they agreed elsewhere, write how that was confirmed.' USING ERRCODE = 'check_violation'; END IF;
  _place := public.exchangeable_week(_property, _week, _from);
  IF _other_week IS NOT NULL THEN
    _other_place := public.exchangeable_week(_property, _other_week, _to);
  ELSE
    SELECT min(place_number) INTO _other_place FROM public.use_schedule_places WHERE property_id = _property AND valid_to IS NULL AND owner_key = _to;
  END IF;
  IF _from = _to OR _other_place IS NULL THEN RAISE EXCEPTION 'Choose another Owner of this home.' USING ERRCODE = 'check_violation'; END IF;
  _change := public.change_published_weeks(_property, CASE WHEN _other_week IS NULL THEN 'gift' ELSE 'exchange' END,
    jsonb_build_array(jsonb_build_object('week_id', _week, 'from_owner_key', _from, 'place_number', _other_place, 'owner_key', _to))
      || CASE WHEN _other_week IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('week_id', _other_week, 'from_owner_key', _to, 'place_number', _place, 'owner_key', _from)) END,
    COALESCE(_how, 'Both Owners agreed on the platform.'), _actor);
  IF _id IS NULL THEN
    INSERT INTO public.use_schedule_exchanges (property_id, kind, week_id, week_start, from_owner_key, other_week_id, other_week_start, to_owner_key, status, confirmation, recorded_by, recorded_at, change_id)
      VALUES (_property, CASE WHEN _other_week IS NULL THEN 'gift' ELSE 'exchange' END, _week, public.use_week_start(_week), _from, _other_week, public.use_week_start(_other_week), _to, 'recorded', _how, _actor, now(), _change) RETURNING id INTO _id;
  ELSE
    UPDATE public.use_schedule_exchanges SET status = 'recorded', confirmation = _how, recorded_by = _actor, recorded_at = now(), change_id = _change WHERE id = _id;
  END IF;
  -- Other open requests for these weeks can't happen any more.
  UPDATE public.use_schedule_exchanges SET status = 'withdrawn', answered_at = now()
   WHERE property_id = _property AND id <> _id AND status IN ('asked', 'agreed') AND (week_id IN (_week, _other_week) OR other_week_id IN (_week, _other_week));
  RETURN jsonb_build_object('result', 'recorded', 'id', _id, 'change_id', _change, 'from', _from, 'to', _to);
END;
$$;

-- C.10(c): every published week that has not begun belongs to whoever has its place now. Returns what moved; nothing the second time.
CREATE OR REPLACE FUNCTION public.move_transferred_weeks(_property uuid, _actor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _m record; _change uuid; _out jsonb := '[]'::jsonb;
BEGIN
  PERFORM 1 FROM public.use_schedule_years WHERE property_id = _property ORDER BY year_number FOR UPDATE;
  FOR _m IN
    SELECT w.owner_key AS from_key, p.owner_key AS to_key, array_agg(w.id) AS ids, jsonb_agg(w.start_date ORDER BY w.start_date) AS starts,
           jsonb_agg(jsonb_build_object('week_id', w.id, 'from_owner_key', w.owner_key, 'place_number', w.place_number, 'owner_key', p.owner_key) ORDER BY w.start_date) AS changes
      FROM public.use_schedule_weeks w
      JOIN public.use_schedule_years y ON y.id = w.year_id AND y.status = 'published'
      JOIN public.use_schedule_settings s ON s.property_id = w.property_id
      JOIN public.use_schedule_places p ON p.property_id = w.property_id AND p.valid_to IS NULL AND p.place_number = w.place_number
     WHERE w.property_id = _property AND w.kind <> 'set_aside' AND w.owner_key <> p.owner_key
       AND public.use_schedule_now() < (w.start_date + time '16:00') AT TIME ZONE s.time_zone
     GROUP BY w.owner_key, p.owner_key ORDER BY 1, 2
  LOOP
    _change := public.change_published_weeks(_property, 'transfer', _m.changes, 'The share changed hands.', _actor);
    UPDATE public.use_schedule_exchanges SET status = 'withdrawn', answered_at = now() WHERE property_id = _property AND status IN ('asked', 'agreed') AND (week_id = ANY (_m.ids) OR other_week_id = ANY (_m.ids));
    _out := _out || jsonb_build_object('change_id', _change, 'from', _m.from_key, 'to', _m.to_key, 'starts', _m.starts);
  END LOOP;
  RETURN _out;
END;
$$;

ALTER TABLE public.use_schedule_exchanges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.use_schedule_exchanges FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.use_schedule_exchanges TO authenticated, service_role;
DROP POLICY IF EXISTS "The two Owners read their exchange" ON public.use_schedule_exchanges;
CREATE POLICY "The two Owners read their exchange" ON public.use_schedule_exchanges FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.is_own_holder_key(auth.uid(), from_owner_key) OR public.is_own_holder_key(auth.uid(), to_owner_key));

REVOKE ALL ON FUNCTION public.use_schedule_audit(uuid, text, uuid, jsonb), public.use_schedule_exchanges_guard(), public.use_week_start(uuid), public.exchangeable_week(uuid, uuid, text), public.ask_use_schedule_exchange(uuid, uuid, uuid, text, text, uuid),
  public.answer_use_schedule_exchange(uuid, text, uuid), public.record_use_schedule_exchange(uuid, uuid, uuid, uuid, text, text, uuid), public.move_transferred_weeks(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ask_use_schedule_exchange(uuid, uuid, uuid, text, text, uuid), public.answer_use_schedule_exchange(uuid, text, uuid),
  public.record_use_schedule_exchange(uuid, uuid, uuid, uuid, text, text, uuid), public.move_transferred_weeks(uuid, uuid) TO service_role;

-- The earlier calendar: nobody writes to it any more, the server included. What was picked stays readable.
DO $$ BEGIN
  IF to_regclass('public.use_calendar_weeks') IS NOT NULL THEN
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.use_calendar_years, public.use_calendar_weeks, public.use_calendar_priority FROM service_role;
    REVOKE ALL ON FUNCTION public.select_use_calendar_week(uuid, integer, text, uuid, integer, text, text, integer, timestamptz), public.advance_use_calendar_turn(uuid, integer, text, text, integer, timestamptz) FROM service_role;
  END IF;
  -- The rule Owners read. A text an admin has changed stays.
  IF to_regclass('public.governance_rules') IS NOT NULL THEN
    UPDATE public.governance_rules SET title = 'Use Schedule',
      body = 'Each share has six weeks in every use year: one holiday week and five others. Owners rank the holidays before the year begins. The order moves on by one place every year. Owners may exchange weeks; the Administrator records it.'
     WHERE property_id IS NULL AND section_key = 'use_calendar_rotation' AND body LIKE 'Occupancy is allocated through the Use Calendar%';
  END IF;
END $$;
-- Its job. The Use Schedule has its own (use-schedule-cron.sql).
DO $$ BEGIN
  IF to_regclass('cron.job') IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'divieight-use-schedule-sweep') THEN
      RAISE EXCEPTION 'Run use-schedule-cron.sql first, then this file: it takes the address and secret from the job that ends here.';
    END IF;
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'divieight-use-calendar-sweep';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

-- Owner distributions are RECORDED, not paid: the Manager pays each owner from the LLC's own bank account, outside divieight, and then
-- records the payment here. Run once in the Supabase SQL editor AFTER distributions.sql, books.sql, capital-events.sql and
-- one-account-one-fee.sql. Safe to run again. If distributions.sql or one-account-one-fee.sql is ever run again, run this again after it.
--
--   1. distribution_payment_records: one row per payment recorded (date paid, method, reference, note). Never edited, never deleted.
--      A wrong one is reversed with a reason, and a corrected one is recorded.
--   2. Recording posts ONE entry (Dr 3100 Member Distributions for that member, Cr 1000 Cash), dated the day it was paid. The capital
--      account follows the books, as before. Reversing posts the mirror entry.
--   3. A distribution goes draft -> authorized -> partly_paid -> paid, or voided. Old ones keep their old status (executed, failed, posted).
--   4. The simulated bank transfer and the owners' payout methods are switched off. Saved methods stay in the table, unread and unused.

-- ---------------------------------------------------------------------------------------------------------
-- 1. The records
-- ---------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.distribution_payment_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES public.distribution_payments(id),
  distribution_id uuid NOT NULL REFERENCES public.distribution_events(id),
  property_id uuid NOT NULL REFERENCES public.properties(id),
  holder_key text NOT NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  paid_on date NOT NULL,
  method text NOT NULL CHECK (method IN ('check', 'ach', 'wire', 'other')),
  reference text NOT NULL CHECK (btrim(reference) <> ''),
  note text,
  entry_id uuid NOT NULL REFERENCES public.journal_entries(id),
  recorded_by uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  reversed_at timestamptz,
  reversed_by uuid,
  reversal_reason text,
  reversal_entry_id uuid REFERENCES public.journal_entries(id),
  CHECK ((reversed_at IS NULL) = (reversal_reason IS NULL))
);
-- A payment has at most one record that stands: the database itself refuses a second.
CREATE UNIQUE INDEX IF NOT EXISTS distribution_payment_records_one_standing ON public.distribution_payment_records (payment_id) WHERE reversed_at IS NULL;
CREATE INDEX IF NOT EXISTS distribution_payment_records_payment_idx ON public.distribution_payment_records (payment_id);
CREATE INDEX IF NOT EXISTS distribution_payment_records_distribution_idx ON public.distribution_payment_records (distribution_id);
CREATE INDEX IF NOT EXISTS distribution_payment_records_property_idx ON public.distribution_payment_records (property_id);

CREATE OR REPLACE FUNCTION public.distribution_payment_records_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A recorded payment is never deleted. Reverse it with a reason.' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.reversed_at IS NOT NULL
     OR (to_jsonb(NEW) - ARRAY['reversed_at', 'reversed_by', 'reversal_reason', 'reversal_entry_id']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['reversed_at', 'reversed_by', 'reversal_reason', 'reversal_entry_id']) THEN
    RAISE EXCEPTION 'A recorded payment can''t be edited. Reverse it with a reason and record it again.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS distribution_payment_records_history ON public.distribution_payment_records;
CREATE TRIGGER distribution_payment_records_history BEFORE UPDATE OR DELETE ON public.distribution_payment_records
  FOR EACH ROW EXECUTE FUNCTION public.distribution_payment_records_guard();

-- The same audit safety net the other money tables have (audit-vault.sql).
DO $$ BEGIN
  IF to_regprocedure('public.audit_row_change()') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS audit_row_change_distribution_payment_records ON public.distribution_payment_records;
    CREATE TRIGGER audit_row_change_distribution_payment_records AFTER INSERT OR UPDATE OR DELETE ON public.distribution_payment_records
      FOR EACH ROW EXECUTE FUNCTION public.audit_row_change('false', 'id', 'method,amount_cents,property_id');
  END IF;
END $$;

ALTER TABLE public.distribution_payment_records ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.distribution_payment_records FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.distribution_payment_records TO service_role;
GRANT SELECT ON public.distribution_payment_records TO authenticated;
DROP POLICY IF EXISTS "managers read payment records" ON public.distribution_payment_records;
CREATE POLICY "managers read payment records" ON public.distribution_payment_records FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'));

-- ---------------------------------------------------------------------------------------------------------
-- 2. The statuses, and how they may move
-- ---------------------------------------------------------------------------------------------------------
ALTER TABLE public.distribution_events DROP CONSTRAINT IF EXISTS distribution_events_status_check;
ALTER TABLE public.distribution_events ADD CONSTRAINT distribution_events_status_check
  CHECK (status IN ('posted', 'voided', 'draft', 'authorized', 'partly_paid', 'paid', 'executed', 'failed'));

CREATE OR REPLACE FUNCTION public.distribution_events_keep_history()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Distributions are never deleted. Void them instead.' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'voided' AND (NEW.status <> 'voided' OR NEW.void_reason IS DISTINCT FROM OLD.void_reason OR NEW.total_amount <> OLD.total_amount OR NEW.record_date <> OLD.record_date) THEN
    RAISE EXCEPTION 'A voided distribution stays as it was.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'voided' AND (NEW.void_reason IS NULL OR btrim(NEW.void_reason) = '') THEN
    RAISE EXCEPTION 'A voided distribution needs a reason.' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.workflow = 'notice' THEN
    IF OLD.status = 'posted' AND (NEW.total_amount <> OLD.total_amount OR NEW.record_date <> OLD.record_date OR NEW.property_id <> OLD.property_id) THEN
      RAISE EXCEPTION 'A posted distribution can''t be edited. Void it and post a corrected one.' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.workflow <> OLD.workflow OR NEW.property_id <> OLD.property_id OR NEW.total_amount <> OLD.total_amount OR NEW.total_cents IS DISTINCT FROM OLD.total_cents
     OR NEW.record_date <> OLD.record_date OR NEW.lines IS DISTINCT FROM OLD.lines OR NEW.split_method IS DISTINCT FROM OLD.split_method
     OR NEW.override_percents IS DISTINCT FROM OLD.override_percents OR NEW.reason IS DISTINCT FROM OLD.reason THEN
    RAISE EXCEPTION 'A distribution can''t be edited. Void it and make a corrected one.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'draft' AND NEW.status IN ('authorized', 'voided'))
    OR (OLD.status IN ('authorized', 'partly_paid', 'paid') AND NEW.status IN ('authorized', 'partly_paid', 'paid', 'voided'))
    -- An old one whose remaining payments are now recorded by hand.
    OR (OLD.status IN ('executed', 'failed') AND NEW.status IN ('partly_paid', 'paid', 'voided'))) THEN
    RAISE EXCEPTION 'A distribution can''t go from % to %.', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- A paid payment goes back to unpaid only when its record was reversed.
CREATE OR REPLACE FUNCTION public.distribution_payments_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A distribution payment is never deleted.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.distribution_id <> OLD.distribution_id OR NEW.holder_key <> OLD.holder_key OR NEW.amount_cents <> OLD.amount_cents OR NEW.member_id <> OLD.member_id THEN
    RAISE EXCEPTION 'A distribution payment can''t be edited.' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'sent' AND NEW.status NOT IN ('sent', 'cancelled') AND NOT (
       NEW.status = 'pending'
       AND EXISTS (SELECT 1 FROM public.distribution_payment_records r WHERE r.payment_id = OLD.id AND r.entry_id = OLD.entry_id AND r.reversed_at IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM public.distribution_payment_records r WHERE r.payment_id = OLD.id AND r.reversed_at IS NULL)) THEN
    RAISE EXCEPTION 'A payment that was made stays as it is. Reverse its record instead.' USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- What authorized distributions still owe now includes the partly paid ones.
CREATE OR REPLACE FUNCTION public.distributable_cash(_property uuid, _exclude uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE
  cash bigint;
  reserve bigint := public.minimum_reserve_cents(_property);
  committed bigint;
BEGIN
  SELECT COALESCE(sum(l.debit_cents) - sum(l.credit_cents), 0)::bigint INTO cash
  FROM public.journal_lines l JOIN public.journal_entries e ON e.id = l.entry_id JOIN public.coa_accounts a ON a.id = l.account_id
  WHERE e.property_id = _property AND a.code = '1000';
  SELECT COALESCE(sum(p.amount_cents), 0)::bigint INTO committed
  FROM public.distribution_payments p JOIN public.distribution_events d ON d.id = p.distribution_id
  WHERE p.property_id = _property AND p.status IN ('pending', 'held', 'processing') AND d.status IN ('authorized', 'partly_paid', 'executed', 'failed')
    AND (_exclude IS NULL OR p.distribution_id <> _exclude);
  RETURN jsonb_build_object('cash_cents', cash, 'reserve_cents', reserve, 'committed_cents', committed, 'distributable_cents', cash - reserve - committed);
END;
$$;

-- Where a distribution stands, from its payments.
CREATE OR REPLACE FUNCTION public.set_distribution_paid_status(_id uuid)
RETURNS text LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  n_paid integer;
  n_open integer;
  next_status text;
BEGIN
  SELECT count(*) FILTER (WHERE status = 'sent'), count(*) FILTER (WHERE status <> 'sent') INTO n_paid, n_open FROM public.distribution_payments WHERE distribution_id = _id;
  next_status := CASE WHEN n_paid = 0 THEN 'authorized' WHEN n_open = 0 THEN 'paid' ELSE 'partly_paid' END;
  UPDATE public.distribution_events SET status = next_status, executed_at = CASE WHEN next_status = 'paid' THEN now() ELSE NULL END WHERE id = _id AND status <> next_status;
  RETURN next_status;
END;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 3. Record what was paid: one owner or several, all or nothing
-- ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_distribution_payments(_id uuid, _holder_keys text[], _paid_on date, _method text, _reference text, _note text, _actor uuid, _meta jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  d public.distribution_events%ROWTYPE;
  p public.distribution_payments%ROWTYPE;
  k text;
  rec uuid;
  entry uuid;
  how text;
  done jsonb := '[]'::jsonb;
BEGIN
  PERFORM public.distribution_require_manager(_actor);
  -- One at a time per distribution: a double click waits here, then finds the payment already recorded.
  SELECT * INTO d FROM public.distribution_events WHERE id = _id AND workflow = 'payout' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Distribution not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF d.status IN ('draft', 'voided') THEN
    RAISE EXCEPTION 'Only an authorized distribution can have payments recorded (this one is %).', d.status USING ERRCODE = 'check_violation';
  END IF;
  IF COALESCE(cardinality(_holder_keys), 0) = 0 THEN
    RAISE EXCEPTION 'Choose who was paid.' USING ERRCODE = 'check_violation';
  END IF;
  how := CASE _method WHEN 'check' THEN 'check' WHEN 'ach' THEN 'ACH' WHEN 'wire' THEN 'wire' WHEN 'other' THEN 'another method' END;
  IF how IS NULL THEN
    RAISE EXCEPTION 'The method is check, ACH, wire or other.' USING ERRCODE = 'check_violation';
  END IF;
  IF _reference IS NULL OR btrim(_reference) = '' THEN
    RAISE EXCEPTION 'Enter the reference: the check number or the bank''s reference.' USING ERRCODE = 'check_violation';
  END IF;
  IF _paid_on IS NULL OR _paid_on > current_date THEN
    RAISE EXCEPTION 'The date paid can''t be in the future.' USING ERRCODE = 'check_violation';
  END IF;
  -- A day's slack, because the authorization is stored in UTC.
  IF _paid_on < (d.authorized_at AT TIME ZONE 'UTC')::date - 1 THEN
    RAISE EXCEPTION 'The date paid can''t be before the distribution was authorized.' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT public.ledger_is_open(d.property_id) THEN
    RAISE EXCEPTION 'The books for this property are not open.' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT public.ledger_period_is_open(d.property_id, _paid_on) THEN
    RAISE EXCEPTION 'The books for % are closed. Reopen that month in Books, then record the payment.', to_char(_paid_on, 'YYYY-MM') USING ERRCODE = 'check_violation';
  END IF;

  FOR k IN SELECT DISTINCT x FROM unnest(_holder_keys) x ORDER BY x LOOP
    SELECT * INTO p FROM public.distribution_payments WHERE distribution_id = d.id AND holder_key = k FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'That owner has no payment on this distribution.' USING ERRCODE = 'no_data_found';
    END IF;
    IF p.status = 'sent' THEN
      RAISE EXCEPTION 'This payment is already recorded. Nothing was recorded twice.' USING ERRCODE = 'unique_violation';
    END IF;
    IF p.status = 'cancelled' THEN
      RAISE EXCEPTION 'This payment was cancelled.' USING ERRCODE = 'check_violation';
    END IF;
    rec := gen_random_uuid();
    entry := public.post_entry(p.property_id,
      jsonb_build_array(jsonb_build_object('code', '3100', 'member_id', p.member_id, 'debit_cents', p.amount_cents), jsonb_build_object('code', '1000', 'credit_cents', p.amount_cents)),
      jsonb_build_object('source', 'distribution', 'source_ref', 'distribution:' || d.id::text || ':' || k || ':' || rec::text, 'entry_date', _paid_on,
        'memo', 'Distribution paid by ' || how || ' (record date ' || d.record_date || ')', 'created_by', _actor, 'ip_address', _meta->>'ip_address', 'user_agent', _meta->>'user_agent'));
    INSERT INTO public.distribution_payment_records (id, payment_id, distribution_id, property_id, holder_key, amount_cents, paid_on, method, reference, note, entry_id, recorded_by)
    VALUES (rec, p.id, d.id, p.property_id, k, p.amount_cents, _paid_on, _method, left(btrim(_reference), 200), NULLIF(left(btrim(COALESCE(_note, '')), 1000), ''), entry, _actor);
    UPDATE public.distribution_payments SET status = 'sent', sent_at = _paid_on::timestamp AT TIME ZONE 'UTC', entry_id = entry, failure_reason = NULL WHERE id = p.id;
    PERFORM public.distribution_audit(_actor, 'distribution.payment_recorded', d.id, jsonb_build_object('property_id', p.property_id, 'record_id', rec, 'payment_id', p.id, 'holder_key', k, 'amount_cents', p.amount_cents,
      'paid_on', _paid_on, 'method', _method, 'reference', left(btrim(_reference), 200), 'entry_id', entry, 'ip_address', _meta->>'ip_address', 'user_agent', _meta->>'user_agent'));
    done := done || jsonb_build_array(jsonb_build_object('record_id', rec, 'holder_key', k, 'amount_cents', p.amount_cents));
  END LOOP;
  RETURN jsonb_build_object('status', public.set_distribution_paid_status(d.id), 'recorded', done);
END;
$$;

-- The mirror entry is dated the day the payment was, so that month still adds up; if that month is closed by now, it is dated today.
CREATE OR REPLACE FUNCTION public.reverse_distribution_entry(_property uuid, _entry uuid, _reason text, _actor uuid, _meta jsonb)
RETURNS uuid LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  day date := (SELECT entry_date FROM public.journal_entries WHERE id = _entry);
BEGIN
  IF NOT public.ledger_period_is_open(_property, day) THEN
    day := current_date;
  END IF;
  RETURN public.reverse_entry(_entry, _reason, jsonb_build_object('created_by', _actor, 'entry_date', day, 'ip_address', _meta->>'ip_address', 'user_agent', _meta->>'user_agent'));
END;
$$;

CREATE OR REPLACE FUNCTION public.reverse_distribution_payment(_record uuid, _reason text, _actor uuid, _meta jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r public.distribution_payment_records%ROWTYPE;
  d public.distribution_events%ROWTYPE;
  entry uuid;
BEGIN
  PERFORM public.distribution_require_manager(_actor);
  IF _reason IS NULL OR btrim(_reason) = '' THEN
    RAISE EXCEPTION 'Say why this record is being reversed.' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO d FROM public.distribution_events WHERE id = (SELECT distribution_id FROM public.distribution_payment_records WHERE id = _record) FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment record not found' USING ERRCODE = 'no_data_found';
  END IF;
  SELECT * INTO r FROM public.distribution_payment_records WHERE id = _record FOR UPDATE;
  IF r.reversed_at IS NOT NULL THEN
    RAISE EXCEPTION 'This record was already reversed.' USING ERRCODE = 'unique_violation';
  END IF;
  IF NOT public.ledger_is_open(r.property_id) THEN
    RAISE EXCEPTION 'The books for this property are not open.' USING ERRCODE = 'check_violation';
  END IF;
  entry := public.reverse_distribution_entry(r.property_id, r.entry_id, 'The payment record was reversed: ' || btrim(_reason), _actor, _meta);
  UPDATE public.distribution_payment_records SET reversed_at = now(), reversed_by = _actor, reversal_reason = left(btrim(_reason), 1000), reversal_entry_id = entry WHERE id = r.id;
  UPDATE public.distribution_payments SET status = 'pending', sent_at = NULL, entry_id = NULL WHERE id = r.payment_id;
  PERFORM public.distribution_audit(_actor, 'distribution.payment_reversed', d.id, jsonb_build_object('property_id', r.property_id, 'record_id', r.id, 'payment_id', r.payment_id, 'holder_key', r.holder_key,
    'amount_cents', r.amount_cents, 'reason', btrim(_reason), 'reversal_entry_id', entry, 'ip_address', _meta->>'ip_address', 'user_agent', _meta->>'user_agent'));
  RETURN jsonb_build_object('status', public.set_distribution_paid_status(d.id), 'distribution_id', d.id, 'holder_key', r.holder_key, 'amount_cents', r.amount_cents);
END;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 4. Void: every payment recorded is reversed in the books, nothing is deleted
-- ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.void_distribution(_id uuid, _reason text, _actor uuid, _meta jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  d public.distribution_events%ROWTYPE;
  p public.distribution_payments%ROWTYPE;
  why text := 'The distribution was voided: ' || btrim(_reason);
  entry uuid;
  reversed integer := 0;
BEGIN
  PERFORM public.distribution_require_manager(_actor);
  IF _reason IS NULL OR btrim(_reason) = '' THEN
    RAISE EXCEPTION 'Say why it is being voided.' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO d FROM public.distribution_events WHERE id = _id AND workflow = 'payout' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Distribution not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF d.status = 'voided' THEN
    RETURN jsonb_build_object('status', 'already_voided');
  END IF;
  IF EXISTS (SELECT 1 FROM public.distribution_payments WHERE distribution_id = d.id AND status = 'sent') AND NOT public.ledger_is_open(d.property_id) THEN
    RAISE EXCEPTION 'The books for this property are not open.' USING ERRCODE = 'check_violation';
  END IF;
  FOR p IN SELECT * FROM public.distribution_payments WHERE distribution_id = d.id ORDER BY holder_key FOR UPDATE LOOP
    IF p.status = 'sent' AND p.entry_id IS NOT NULL AND p.reversed_at IS NULL THEN
      entry := public.reverse_distribution_entry(d.property_id, p.entry_id, why, _actor, _meta);
      UPDATE public.distribution_payment_records SET reversed_at = now(), reversed_by = _actor, reversal_reason = left(why, 1000), reversal_entry_id = entry WHERE payment_id = p.id AND reversed_at IS NULL;
      UPDATE public.distribution_payments SET reversed_at = now() WHERE id = p.id;
      reversed := reversed + 1;
    ELSIF p.status IN ('pending', 'held', 'processing', 'failed') THEN
      UPDATE public.distribution_payments SET status = 'cancelled' WHERE id = p.id;
    END IF;
  END LOOP;
  UPDATE public.distribution_events SET status = 'voided', voided_at = now(), voided_by = _actor, void_reason = left(btrim(_reason), 1000) WHERE id = d.id;
  PERFORM public.distribution_audit(_actor, 'distribution.voided', d.id, jsonb_build_object('property_id', d.property_id, 'was', d.status, 'entries_reversed', reversed, 'reason', btrim(_reason),
    'ip_address', _meta->>'ip_address', 'user_agent', _meta->>'user_agent'));
  RETURN jsonb_build_object('status', 'voided', 'entries_reversed', reversed);
END;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 5. The simulated transfers and the payout methods are switched off. The saved rows stay.
-- ---------------------------------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.claim_distribution_payments(uuid, uuid, jsonb, text);
DROP FUNCTION IF EXISTS public.record_payment_result(uuid, text, text, text, uuid, jsonb);
DROP FUNCTION IF EXISTS public.finalize_distribution(uuid, uuid, jsonb);
DROP FUNCTION IF EXISTS public.retry_failed_payment(uuid, uuid, jsonb);
DROP FUNCTION IF EXISTS public.save_payout_method(text, text, text, text, uuid, jsonb);
DROP FUNCTION IF EXISTS public.remove_payout_method(text, uuid, jsonb);

CREATE OR REPLACE FUNCTION public.member_payout_methods_closed()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  RAISE EXCEPTION 'divieight doesn''t keep owners'' bank details. The Manager pays owners from the LLC''s bank account.' USING ERRCODE = 'check_violation';
END;
$$;
DROP TRIGGER IF EXISTS member_payout_methods_closed ON public.member_payout_methods;
CREATE TRIGGER member_payout_methods_closed BEFORE INSERT OR UPDATE OR DELETE ON public.member_payout_methods
  FOR EACH ROW EXECUTE FUNCTION public.member_payout_methods_closed();

-- ---------------------------------------------------------------------------------------------------------
-- 6. Access: only the server calls these
-- ---------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.record_distribution_payments(uuid, text[], date, text, text, text, uuid, jsonb), public.reverse_distribution_payment(uuid, text, uuid, jsonb), public.void_distribution(uuid, text, uuid, jsonb),
  public.set_distribution_paid_status(uuid), public.reverse_distribution_entry(uuid, uuid, text, uuid, jsonb), public.distributable_cash(uuid, uuid), public.distribution_payment_records_guard(),
  public.member_payout_methods_closed(), public.distribution_payments_guard(), public.distribution_events_keep_history() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_distribution_payments(uuid, text[], date, text, text, text, uuid, jsonb), public.reverse_distribution_payment(uuid, text, uuid, jsonb), public.void_distribution(uuid, text, uuid, jsonb),
  public.distributable_cash(uuid, uuid) TO service_role;

NOTIFY pgrst, 'reload schema';

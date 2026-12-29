-- The Heavy Lifting Agent is chosen from the first reservation, and is final at eight shares.
--
-- Run after: heavy-lifting-agent.sql, property-agent.sql, agents-broker-relationship.sql, eo-expiry-tracking.sql and reservation-guard.sql.
-- Safe to re-run. No choice, reservation or message is changed or deleted.
--
-- What it does:
--   1. The history records how and when a choice ended (three new columns). What was recorded about a choice can't be changed afterwards.
--   2. The agent must represent a buyer with an active reservation in this home. An agent assigned for this one home counts here, and the
--      agent they replaced here does not.
--   3. With all eight shares taken (shares the seller keeps count), an agent who has accepted can't be changed or removed,
--      unless they can no longer act: insurance lapsed, license not verified, no longer active, or no buyer left in this home.
--   4. The Master Briefcase messages can be read by the accepted agent and the Manager. An agent who was replaced can no longer read them.

-- 1. History ------------------------------------------------------------------------------------------------
ALTER TABLE public.pod_hla_selections
  ADD COLUMN IF NOT EXISTS ended_at timestamptz,
  ADD COLUMN IF NOT EXISTS ended_how text,
  ADD COLUMN IF NOT EXISTS ended_reason text;

CREATE OR REPLACE FUNCTION public.keep_hla_selection_history()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF (NEW.pod_id, NEW.cycle, NEW.property_id, NEW.agent_id, NEW.selected_at) IS DISTINCT FROM (OLD.pod_id, OLD.cycle, OLD.property_id, OLD.agent_id, OLD.selected_at)
     OR NEW.selection_basis IS DISTINCT FROM OLD.selection_basis
     OR (OLD.outcome <> 'pending_acceptance' AND (NEW.outcome, NEW.outcome_at) IS DISTINCT FROM (OLD.outcome, OLD.outcome_at))
     OR (OLD.ended_at IS NOT NULL AND (NEW.ended_at, NEW.ended_how, NEW.ended_reason) IS DISTINCT FROM (OLD.ended_at, OLD.ended_how, OLD.ended_reason)) THEN
    RAISE EXCEPTION 'The selection history can''t be changed.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS pod_hla_selections_keep_history ON public.pod_hla_selections;
CREATE TRIGGER pod_hla_selections_keep_history
  BEFORE UPDATE ON public.pod_hla_selections
  FOR EACH ROW EXECUTE FUNCTION public.keep_hla_selection_history();

-- 2. Who can be chosen --------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agent_has_buyer_in_pod(_agent uuid, _property uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.pod_reservations r
    WHERE r.property_id = _property AND r.status = 'reserved'
      AND public.effective_resident_agent(r.buyer_account_id, r.property_id) = _agent
  );
$$;
REVOKE ALL ON FUNCTION public.agent_has_buyer_in_pod(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agent_has_buyer_in_pod(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.enforce_hla_eligible_pool()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.heavy_lifting_agent_id IS NOT NULL AND NOT public.agent_has_buyer_in_pod(NEW.heavy_lifting_agent_id, NEW.property_id) THEN
    RAISE EXCEPTION 'Agent % is not tethered to any buyer in this pod', NEW.heavy_lifting_agent_id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.enforce_hla_selection_pool()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.agent_has_buyer_in_pod(NEW.agent_id, NEW.property_id) THEN
    RAISE EXCEPTION 'Agent % is not in this pod''s eligible pool', NEW.agent_id;
  END IF;
  RETURN NEW;
END;
$$;

-- 3. Final at eight shares ----------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.hla_agent_can_act(_agent uuid, _property uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.agent_has_buyer_in_pod(_agent, _property) AND EXISTS (
    SELECT 1 FROM public.agents a
    WHERE a.id = _agent
      AND a.eo_lapsed IS NOT TRUE
      AND (a.eo_expires_at IS NULL OR a.eo_expires_at > now())
      AND a.license_verified IS NOT FALSE
      AND COALESCE(a.relationship_status::text, 'active') = 'active'
  );
$$;
REVOKE ALL ON FUNCTION public.hla_agent_can_act(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hla_agent_can_act(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.enforce_hla_final()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _filled integer;
BEGIN
  IF OLD.hla_status::text <> 'accepted' OR OLD.heavy_lifting_agent_id IS NULL
     OR (NEW.hla_status = OLD.hla_status AND NEW.heavy_lifting_agent_id IS NOT DISTINCT FROM OLD.heavy_lifting_agent_id) THEN
    RETURN NEW;
  END IF;
  -- The home is locked first, so a share reserved at this moment is counted.
  SELECT public.kept_shares(p.exit_type::text, p.retained_shares::integer) INTO _filled
    FROM public.properties p WHERE p.id = OLD.property_id FOR UPDATE;
  SELECT COALESCE(_filled, 0) + COALESCE(SUM(r.shares_reserved), 0) INTO _filled
    FROM public.pod_reservations r WHERE r.property_id = OLD.property_id AND r.status = 'reserved';
  IF _filled >= 8 AND public.hla_agent_can_act(OLD.heavy_lifting_agent_id, OLD.property_id) THEN
    RAISE EXCEPTION 'HLA_FINAL: all eight shares are reserved, so the Heavy Lifting Agent can''t be changed.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS pods_enforce_hla_final ON public.pods;
CREATE TRIGGER pods_enforce_hla_final
  BEFORE UPDATE OF heavy_lifting_agent_id, hla_status ON public.pods
  FOR EACH ROW EXECUTE FUNCTION public.enforce_hla_final();

-- 4. The Master Briefcase -----------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Pod agents can read pod messages" ON public.pod_messages;
DROP POLICY IF EXISTS "The accepted Heavy Lifting Agent reads pod messages" ON public.pod_messages;
CREATE POLICY "The accepted Heavy Lifting Agent reads pod messages" ON public.pod_messages
  FOR SELECT TO authenticated USING (
    public.has_role(auth.uid(), 'admin')
    OR EXISTS (
      SELECT 1 FROM public.pods p
      JOIN public.agents a ON a.id = p.heavy_lifting_agent_id
      WHERE p.id = pod_messages.pod_id AND p.hla_status = 'accepted' AND a.auth_user_id = auth.uid()
    )
  );

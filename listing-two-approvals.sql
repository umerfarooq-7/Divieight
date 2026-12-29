-- Client change A8: a listing is published only after its Listing Agent AND divieight approved exactly what will be shown.
-- Run in the Supabase SQL editor AFTER listing-agent-approval.sql, listing-agent-engagement.sql, listing-approval-escalation.sql, listing-lock.sql,
-- reservation-guard.sql and audit-vault.sql. Safe to run again.
--
--   listing_versions   one row for each time a seller sends a listing (or a change to a live one) for approval. It holds the exact facts, text, photos and
--                      captions, who approved them and when. What is published is always a copy of an approved version.
--
--   1. A new listing: the seller sends it, the Listing Agent decides every item, the phrase scan runs, divieight approves, it is published.
--   2. A live listing: the seller sends a change. The public page keeps the approved version until the change has both approvals.
--   3. The database refuses "listed", and any change to published text or photos, unless it comes from publish_listing_version(), whoever is writing.
--   4. Listings that are already live stay live, recorded as published under the earlier process.
--
-- Listings that were waiting when this runs are sent to their Listing Agent once more: the agent has never been asked to approve the facts, the price or the photos.
-- Nothing that was signed, decided or logged is deleted.

CREATE TABLE IF NOT EXISTS public.listing_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('new', 'change', 'earlier')),
  status text NOT NULL CHECK (status IN ('agent_review', 'changes_requested', 'admin_review', 'declined', 'approved', 'published', 'superseded', 'replaced')),
  facts jsonb NOT NULL,
  media jsonb NOT NULL DEFAULT '[]'::jsonb,
  submitted_by uuid,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  agent_id uuid,
  agent_approved_by uuid,
  agent_approved_role text,
  agent_approved_at timestamptz,
  agent_comment text,
  scanned_at timestamptz,
  flagged_phrases text[] NOT NULL DEFAULT '{}',
  flagged_excerpts jsonb NOT NULL DEFAULT '[]'::jsonb,
  admin_approved_by uuid,
  admin_approved_at timestamptz,
  declined_by uuid,
  declined_at timestamptz,
  decline_reason text,
  published_at timestamptz,
  note text
);
CREATE INDEX IF NOT EXISTS listing_versions_property_idx ON public.listing_versions (property_id, submitted_at DESC);
CREATE INDEX IF NOT EXISTS listing_versions_status_idx ON public.listing_versions (status);
CREATE UNIQUE INDEX IF NOT EXISTS listing_versions_one_open ON public.listing_versions (property_id) WHERE status IN ('agent_review', 'admin_review', 'approved');

ALTER TABLE public.listing_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.listing_versions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.listing_versions TO authenticated;
GRANT ALL ON public.listing_versions TO service_role;
DROP POLICY IF EXISTS "sellers read own listing versions" ON public.listing_versions;
CREATE POLICY "sellers read own listing versions" ON public.listing_versions FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.properties p WHERE p.id = listing_versions.property_id AND p.seller_id = auth.uid()));

ALTER TABLE public.listing_content_items ADD COLUMN IF NOT EXISTS version_id uuid REFERENCES public.listing_versions(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS listing_content_items_version_idx ON public.listing_content_items (version_id);
-- Only the server writes the approval queue and the reviews.
REVOKE INSERT, UPDATE, DELETE ON public.listing_content_items, public.compliance_reviews FROM anon, authenticated;

DO $$ BEGIN
  IF to_regprocedure('public.audit_row_change()') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS audit_row_change_listing_versions ON public.listing_versions;
    CREATE TRIGGER audit_row_change_listing_versions AFTER INSERT OR UPDATE OR DELETE ON public.listing_versions
      FOR EACH ROW EXECUTE FUNCTION public.audit_row_change('false', 'id', 'status,kind,property_id');
  END IF;
END $$;

-- ---------------------------------------------------------------------------------------------------------
-- What a listing shows
-- ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.listing_facts(_p public.properties)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT jsonb_build_object(
    'address', _p.address, 'city', _p.city, 'state', _p.state, 'zip', _p.zip, 'property_type', _p.property_type, 'usage_tag', _p.usage_tag,
    'bedrooms', _p.bedrooms, 'bathrooms', _p.bathrooms, 'square_footage', _p.square_footage, 'amenities', _p.amenities,
    'listing_price', _p.listing_price, 'description', _p.description, 'exit_type', _p.exit_type, 'retained_shares', _p.retained_shares);
$$;

CREATE OR REPLACE FUNCTION public.listing_media(_property_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', m.id, 'url', m.url, 'media_type', m.media_type, 'caption', m.caption, 'narrative', m.narrative, 'display_order', m.display_order)
                            ORDER BY m.display_order, m.id), '[]'::jsonb)
    FROM public.property_media m WHERE m.property_id = _property_id;
$$;

/* The facts a Listing Agent approves, in words. */
CREATE OR REPLACE FUNCTION public.listing_facts_text(_f jsonb)
RETURNS text LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT concat_ws(E'\n',
    'Address: ' || concat_ws(', ', _f->>'address', _f->>'city', concat_ws(' ', _f->>'state', _f->>'zip')),
    'Price: ' || COALESCE('$' || to_char((_f->>'listing_price')::numeric, 'FM999,999,999,990'), 'not entered'),
    'Property type: ' || COALESCE(_f->>'property_type', 'not entered'),
    'Use: ' || CASE _f->>'usage_tag' WHEN 'owner_occupied' THEN 'Owner-Occupied / Lifestyle' WHEN 'short_term_rental' THEN 'Short-Term Rental' ELSE 'not entered' END,
    'Bedrooms: ' || COALESCE(_f->>'bedrooms', 'not entered'),
    'Bathrooms: ' || COALESCE(_f->>'bathrooms', 'not entered'),
    'Square footage: ' || COALESCE(_f->>'square_footage', 'not entered'),
    'Amenities: ' || COALESCE((SELECT NULLIF(string_agg(a, ', '), '') FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(_f->'amenities') = 'array' THEN _f->'amenities' ELSE '[]'::jsonb END) a), 'none'),
    'Exit type: ' || CASE WHEN _f->>'exit_type' = 'hybrid_exit' THEN 'Hybrid Exit, seller keeps ' || COALESCE(_f->>'retained_shares', '0') || ' of 8 shares' ELSE 'Full Exit' END);
$$;

/* A listing or change that no longer counts: the content moved on, so its approvals do too. The items stay on file. */
CREATE OR REPLACE FUNCTION public.close_open_listing_version(_property_id uuid, _note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.listing_versions SET status = 'replaced', note = _note WHERE property_id = _property_id AND status IN ('agent_review', 'admin_review', 'approved');
  UPDATE public.listing_content_items SET disposition = 'replaced' WHERE property_id = _property_id AND disposition IN ('pending', 'rejected');
END;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 1. The seller sends a listing, or a change to a live one
-- ---------------------------------------------------------------------------------------------------------
-- _facts and _media are used only for a live listing: they are the proposed change. For a new listing the saved property is what is sent.
-- Exit type and kept shares are never part of a change here.
CREATE OR REPLACE FUNCTION public.submit_listing_version(_property_id uuid, _actor uuid, _facts jsonb DEFAULT NULL, _media jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _p public.properties%ROWTYPE;
  _was_facts jsonb;
  _was_media jsonb;
  _f jsonb;
  _m jsonb := '[]'::jsonb;
  _live boolean;
  _id uuid;
  _e jsonb;
  _old jsonb;
  _n integer := 0;
  _photos integer := 0;
  _items integer;
  _url text;
  _type text;
BEGIN
  SELECT * INTO _p FROM public.properties WHERE id = _property_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Property not found.'; END IF;
  IF _p.listing_status::text IN ('system_lock', 'closing_ready', 'active') THEN
    RAISE EXCEPTION 'This listing is locked: the pod is full, so the property can no longer be edited.' USING ERRCODE = 'check_violation';
  END IF;
  _live := _p.status::text = 'listed';
  _was_facts := public.listing_facts(_p);
  _was_media := public.listing_media(_property_id);
  _f := _was_facts;
  _m := _was_media;

  IF _live THEN
    IF _facts IS NOT NULL THEN
      SELECT _was_facts || COALESCE(jsonb_object_agg(k, v), '{}'::jsonb) INTO _f FROM jsonb_each(_facts) AS e(k, v)
        WHERE k IN ('address', 'city', 'state', 'zip', 'property_type', 'usage_tag', 'bedrooms', 'bathrooms', 'square_footage', 'amenities', 'listing_price', 'description');
    END IF;
    IF _media IS NOT NULL THEN
      _m := '[]'::jsonb;
      FOR _e IN SELECT value FROM jsonb_array_elements(_media) LOOP
        SELECT value INTO _old FROM jsonb_array_elements(_was_media) WHERE value->>'id' = _e->>'id';
        _type := COALESCE(_old->>'media_type', _e->>'media_type');
        _url := COALESCE(_old->>'url', _e->>'url');
        IF _type NOT IN ('photo', 'virtual_tour', 'video') OR (_type <> 'virtual_tour' AND _url IS NULL) THEN RAISE EXCEPTION 'That file cannot be used in a listing.'; END IF;
        IF _old IS NULL AND _url IS NOT NULL AND _url NOT LIKE _property_id::text || '/%' THEN RAISE EXCEPTION 'That file does not belong to this listing.'; END IF;
        _m := _m || jsonb_build_array(jsonb_build_object('id', COALESCE(_old->>'id', gen_random_uuid()::text), 'url', _url, 'media_type', _type,
          'caption', NULLIF(btrim(_e->>'caption'), ''), 'narrative', NULLIF(btrim(_e->>'narrative'), ''), 'display_order', _n));
        _n := _n + 1;
      END LOOP;
    END IF;
    IF _f = _was_facts AND (SELECT COALESCE(jsonb_agg((value - 'display_order') || jsonb_build_object('caption', NULLIF(btrim(value->>'caption'), ''), 'narrative', NULLIF(btrim(value->>'narrative'), '')) ORDER BY o), '[]'::jsonb) FROM jsonb_array_elements(_m) WITH ORDINALITY t(value, o))
       = (SELECT COALESCE(jsonb_agg((value - 'display_order') || jsonb_build_object('caption', NULLIF(btrim(value->>'caption'), ''), 'narrative', NULLIF(btrim(value->>'narrative'), '')) ORDER BY o), '[]'::jsonb) FROM jsonb_array_elements(_was_media) WITH ORDINALITY t(value, o)) THEN
      RAISE EXCEPTION 'Nothing has changed, so there is nothing to approve.' USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  PERFORM public.close_open_listing_version(_property_id, 'The seller sent a newer version.');
  INSERT INTO public.listing_versions (property_id, kind, status, facts, media, submitted_by)
    VALUES (_property_id, CASE WHEN _live THEN 'change' ELSE 'new' END, 'agent_review', _f, _m, _actor) RETURNING id INTO _id;

  -- The facts and price are always approved, so a listing with no photos and no text still goes to the agent. A change asks only about what changed.
  IF NOT _live OR (_f - 'description') <> (_was_facts - 'description') THEN
    INSERT INTO public.listing_content_items (property_id, version_id, item_type, label, contributor_id, original_content)
      VALUES (_property_id, _id, 'facts', 'Property facts and price', _actor, public.listing_facts_text(_f));
  END IF;
  IF (NOT _live AND NULLIF(btrim(_f->>'description'), '') IS NOT NULL) OR (_live AND (_f->>'description') IS DISTINCT FROM (_was_facts->>'description')) THEN
    INSERT INTO public.listing_content_items (property_id, version_id, item_type, label, contributor_id, original_content)
      VALUES (_property_id, _id, 'description', 'Listing description', _actor, COALESCE(NULLIF(btrim(_f->>'description'), ''), '(The description is removed.)'));
  END IF;
  SELECT count(*) INTO _photos FROM jsonb_array_elements(_m) WHERE value->>'media_type' <> 'virtual_tour';
  IF (NOT _live AND _photos > 0)
     OR (_live AND (SELECT COALESCE(jsonb_agg(value->>'url' ORDER BY o), '[]'::jsonb) FROM jsonb_array_elements(_m) WITH ORDINALITY t(value, o) WHERE value->>'media_type' <> 'virtual_tour')
              <> (SELECT COALESCE(jsonb_agg(value->>'url' ORDER BY o), '[]'::jsonb) FROM jsonb_array_elements(_was_media) WITH ORDINALITY t(value, o) WHERE value->>'media_type' <> 'virtual_tour')) THEN
    INSERT INTO public.listing_content_items (property_id, version_id, item_type, label, contributor_id, original_content)
      VALUES (_property_id, _id, 'photos', 'Photos', _actor, _photos || CASE WHEN _photos = 1 THEN ' photo' ELSE ' photos' END || ' in this order');
  END IF;
  _n := 0;
  FOR _e IN SELECT value FROM jsonb_array_elements(_m) LOOP
    SELECT value INTO _old FROM jsonb_array_elements(_was_media) WHERE value->>'id' = _e->>'id';
    IF _e->>'media_type' <> 'virtual_tour' THEN _n := _n + 1; END IF;
    IF NULLIF(btrim(_e->>'caption'), '') IS DISTINCT FROM (CASE WHEN _live THEN NULLIF(btrim(_old->>'caption'), '') END) THEN
      INSERT INTO public.listing_content_items (property_id, version_id, item_type, label, media_id, contributor_id, original_content)
        VALUES (_property_id, _id, 'photo_caption', 'Photo caption ' || _n, (_e->>'id')::uuid, _actor, COALESCE(NULLIF(btrim(_e->>'caption'), ''), '(The caption is removed.)'));
    END IF;
    IF NULLIF(btrim(_e->>'narrative'), '') IS DISTINCT FROM (CASE WHEN _live THEN NULLIF(btrim(_old->>'narrative'), '') END) THEN
      INSERT INTO public.listing_content_items (property_id, version_id, item_type, label, media_id, contributor_id, original_content)
        VALUES (_property_id, _id, 'virtual_tour_narrative', 'Virtual tour narrative', (_e->>'id')::uuid, _actor, COALESCE(NULLIF(btrim(_e->>'narrative'), ''), '(The text is removed.)'));
    END IF;
  END LOOP;
  -- A removed virtual tour changes nothing else: the agent still sees and approves it.
  IF _live AND EXISTS (SELECT 1 FROM jsonb_array_elements(_was_media) w WHERE w.value->>'media_type' = 'virtual_tour' AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(_m) m WHERE m.value->>'id' = w.value->>'id')) THEN
    INSERT INTO public.listing_content_items (property_id, version_id, item_type, label, contributor_id, original_content)
      VALUES (_property_id, _id, 'virtual_tour_narrative', 'Virtual tour narrative', _actor, '(The virtual tour text is removed.)');
  END IF;
  SELECT count(*) INTO _items FROM public.listing_content_items WHERE version_id = _id;
  IF _items = 0 THEN
    INSERT INTO public.listing_content_items (property_id, version_id, item_type, label, contributor_id, original_content)
      VALUES (_property_id, _id, 'photos', 'Photos', _actor, _photos || ' photos in this order');
    _items := 1;
  END IF;

  IF NOT _live THEN
    PERFORM set_config('divieight.listing_write', 'internal', true);
    UPDATE public.properties SET status = 'pending_review', content_approval_status = 'pending', compliance_status = 'not_started',
      listing_rejection_reason = NULL, listing_rejected_at = NULL WHERE id = _property_id;
    PERFORM set_config('divieight.listing_write', '', true);
  END IF;
  RETURN jsonb_build_object('version_id', _id, 'kind', CASE WHEN _live THEN 'change' ELSE 'new' END, 'item_count', _items);
END;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 2. The Listing Agent (or their Broker of Record when they are unavailable) decides one item
-- ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.decide_listing_item(_item_id uuid, _disposition text, _revised text, _reason text, _comment text, _note text, _actor uuid, _agent_id uuid, _broker_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _i public.listing_content_items%ROWTYPE;
  _v public.listing_versions%ROWTYPE;
  _p public.properties%ROWTYPE;
  _left integer;
  _status text;
BEGIN
  SELECT * INTO _i FROM public.listing_content_items WHERE id = _item_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Content item not found.'; END IF;
  SELECT * INTO _p FROM public.properties WHERE id = _i.property_id FOR UPDATE;
  SELECT * INTO _v FROM public.listing_versions WHERE id = _i.version_id FOR UPDATE;
  SELECT * INTO _i FROM public.listing_content_items WHERE id = _item_id FOR UPDATE;
  IF _v.id IS NULL OR _v.status <> 'agent_review' OR _i.disposition <> 'pending' THEN
    RAISE EXCEPTION 'This item is no longer waiting for a decision. Refresh the page.' USING ERRCODE = 'check_violation';
  END IF;
  IF _p.listing_agent_id IS NULL OR _p.listing_agent_engagement_status IS DISTINCT FROM 'accepted' THEN
    RAISE EXCEPTION 'Accept the engagement before reviewing this property.' USING ERRCODE = 'check_violation';
  END IF;
  -- Only this listing's own agent, or that agent's broker. divieight cannot give the agent's approval.
  IF NOT (COALESCE(_agent_id = _p.listing_agent_id, false)
          OR COALESCE(_broker_id = (SELECT a.broker_id FROM public.agents a WHERE a.id = _p.listing_agent_id), false)) THEN
    RAISE EXCEPTION 'Not authorized for this listing.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF _disposition NOT IN ('approved', 'approved_with_modification', 'rejected') THEN RAISE EXCEPTION 'Unknown decision.'; END IF;
  IF _disposition = 'approved_with_modification' THEN
    IF NULLIF(btrim(_revised), '') IS NULL THEN RAISE EXCEPTION 'Provide the revised text.'; END IF;
    IF _i.item_type NOT IN ('description', 'photo_caption', 'virtual_tour_narrative') OR (_i.item_type <> 'description' AND _i.media_id IS NULL) THEN
      RAISE EXCEPTION 'Facts, price and photos are approved or sent back. The seller makes the change.' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF _disposition = 'rejected' AND NULLIF(btrim(_reason), '') IS NULL THEN RAISE EXCEPTION 'A reason is required to reject content.'; END IF;

  UPDATE public.listing_content_items SET
    disposition = _disposition,
    revised_content = CASE WHEN _disposition = 'approved_with_modification' THEN btrim(_revised) END,
    reject_reason = CASE WHEN _disposition = 'rejected' THEN btrim(_reason) END,
    decided_by_agent_id = _agent_id,
    decided_by_broker_id = CASE WHEN _agent_id IS NULL THEN _broker_id END,
    agent_unavailable = _agent_id IS NULL,
    unavailability_note = CASE WHEN _agent_id IS NULL THEN COALESCE(NULLIF(btrim(_note), ''), 'Listing Agent unavailable: decided by their Broker of Record.') END,
    decided_at = now()
  WHERE id = _item_id;

  -- The agent's wording becomes part of this version. The live page and the seller's own draft are not touched until it is published.
  IF _disposition = 'approved_with_modification' THEN
    IF _i.item_type = 'description' THEN
      UPDATE public.listing_versions SET facts = facts || jsonb_build_object('description', btrim(_revised)) WHERE id = _v.id;
    ELSE
      UPDATE public.listing_versions SET media = (
        SELECT jsonb_agg(CASE WHEN value->>'id' = _i.media_id::text THEN value || jsonb_build_object(CASE WHEN _i.item_type = 'photo_caption' THEN 'caption' ELSE 'narrative' END, btrim(_revised)) ELSE value END ORDER BY o)
          FROM jsonb_array_elements(media) WITH ORDINALITY t(value, o)) WHERE id = _v.id;
    END IF;
  END IF;

  IF NULLIF(btrim(_comment), '') IS NOT NULL THEN
    UPDATE public.listing_versions SET agent_comment = concat_ws(E'\n', agent_comment, COALESCE(_i.label, _i.item_type) || ': ' || btrim(_comment)) WHERE id = _v.id;
  END IF;

  IF _disposition = 'rejected' THEN
    UPDATE public.listing_versions SET status = 'changes_requested', declined_by = _actor, declined_at = now(), decline_reason = btrim(_reason) WHERE id = _v.id;
    UPDATE public.listing_content_items SET disposition = 'replaced' WHERE version_id = _v.id AND disposition = 'pending';
    _status := 'changes_requested';
  ELSE
    SELECT count(*) INTO _left FROM public.listing_content_items WHERE version_id = _v.id AND disposition = 'pending';
    IF _left > 0 THEN RETURN jsonb_build_object('status', 'agent_review', 'version_id', _v.id, 'property_id', _p.id, 'kind', _v.kind, 'left', _left); END IF;
    UPDATE public.listing_versions SET status = 'admin_review', agent_id = _p.listing_agent_id, agent_approved_by = _actor, agent_approved_at = now(),
      agent_approved_role = CASE WHEN _agent_id IS NULL THEN 'broker_of_record' ELSE 'listing_agent' END WHERE id = _v.id;
    _status := 'admin_review';
  END IF;
  IF _v.kind = 'new' THEN
    PERFORM set_config('divieight.listing_write', 'internal', true);
    IF _status = 'admin_review' THEN
      UPDATE public.properties SET content_approval_status = 'approved', compliance_status = 'waiting_review' WHERE id = _p.id;
    ELSE
      UPDATE public.properties SET content_approval_status = 'changes_requested', compliance_status = 'not_started', status = 'draft',
        listing_rejection_reason = btrim(_reason), listing_rejected_at = now() WHERE id = _p.id;
    END IF;
    PERFORM set_config('divieight.listing_write', '', true);
  END IF;
  RETURN jsonb_build_object('status', _status, 'version_id', _v.id, 'property_id', _p.id, 'kind', _v.kind, 'left', 0);
END;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 3. The Listing Agent sends the whole listing back, or divieight decides
-- ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.return_listing_version(_version_id uuid, _actor uuid, _reason text, _by text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _v public.listing_versions%ROWTYPE;
  _property uuid;
BEGIN
  IF _by NOT IN ('agent', 'admin') THEN RAISE EXCEPTION 'Unknown decision.'; END IF;
  IF NULLIF(btrim(_reason), '') IS NULL THEN RAISE EXCEPTION 'A reason is required.'; END IF;
  IF _by = 'admin' AND NOT public.has_role(_actor, 'admin') THEN RAISE EXCEPTION 'Not authorized.' USING ERRCODE = 'insufficient_privilege'; END IF;
  SELECT property_id INTO _property FROM public.listing_versions WHERE id = _version_id;
  PERFORM 1 FROM public.properties WHERE id = _property FOR UPDATE;
  SELECT * INTO _v FROM public.listing_versions WHERE id = _version_id FOR UPDATE;
  IF NOT FOUND OR NOT (_v.status IN ('admin_review', 'approved') OR (_by = 'agent' AND _v.status = 'agent_review')) THEN
    RAISE EXCEPTION 'This listing is no longer waiting for a decision. Refresh the page.' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.listing_versions SET status = CASE WHEN _by = 'agent' THEN 'changes_requested' ELSE 'declined' END,
    declined_by = _actor, declined_at = now(), decline_reason = btrim(_reason) WHERE id = _v.id;
  UPDATE public.listing_content_items SET disposition = 'replaced' WHERE version_id = _v.id AND disposition = 'pending';
  IF _v.kind = 'new' THEN
    PERFORM set_config('divieight.listing_write', 'internal', true);
    UPDATE public.properties SET status = 'draft', content_approval_status = 'changes_requested', compliance_status = CASE WHEN _by = 'admin' THEN 'denied' ELSE 'not_started' END,
      listing_rejection_reason = btrim(_reason), listing_rejected_at = now() WHERE id = _v.property_id;
    PERFORM set_config('divieight.listing_write', '', true);
  END IF;
  RETURN jsonb_build_object('property_id', _v.property_id, 'kind', _v.kind);
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_listing_version(_version_id uuid, _admin uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _v public.listing_versions%ROWTYPE; _property uuid;
BEGIN
  IF NOT public.has_role(_admin, 'admin') THEN RAISE EXCEPTION 'Not authorized.' USING ERRCODE = 'insufficient_privilege'; END IF;
  SELECT property_id INTO _property FROM public.listing_versions WHERE id = _version_id;
  PERFORM 1 FROM public.properties WHERE id = _property FOR UPDATE;
  SELECT * INTO _v FROM public.listing_versions WHERE id = _version_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Listing not found.'; END IF;
  IF _v.status = 'agent_review' THEN RAISE EXCEPTION 'The Listing Agent has not approved this listing yet.' USING ERRCODE = 'check_violation'; END IF;
  IF _v.status <> 'admin_review' OR _v.agent_approved_at IS NULL THEN
    RAISE EXCEPTION 'This listing is no longer waiting for a decision. Refresh the page.' USING ERRCODE = 'check_violation';
  END IF;
  IF _v.scanned_at IS NULL THEN RAISE EXCEPTION 'The phrase scan has not run for this listing yet.' USING ERRCODE = 'check_violation'; END IF;
  UPDATE public.listing_versions SET status = 'approved', admin_approved_by = _admin, admin_approved_at = now() WHERE id = _v.id;
  IF _v.kind = 'new' THEN
    PERFORM set_config('divieight.listing_write', 'internal', true);
    UPDATE public.properties SET compliance_status = 'cleared' WHERE id = _v.property_id;
    PERFORM set_config('divieight.listing_write', '', true);
  END IF;
  RETURN jsonb_build_object('property_id', _v.property_id, 'kind', _v.kind);
END;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 4. Publishing: the only way a listing, or a change to one, becomes visible
-- ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.publish_listing_version(_version_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _v public.listing_versions%ROWTYPE;
  _p public.properties%ROWTYPE;
  _f jsonb;
BEGIN
  SELECT * INTO _v FROM public.listing_versions WHERE id = _version_id;
  SELECT * INTO _p FROM public.properties WHERE id = _v.property_id FOR UPDATE;
  SELECT * INTO _v FROM public.listing_versions WHERE id = _version_id FOR UPDATE;
  IF _v.id IS NULL OR _p.id IS NULL THEN RAISE EXCEPTION 'Listing not found.'; END IF;
  IF _v.status <> 'approved' OR _v.agent_approved_at IS NULL OR _v.admin_approved_at IS NULL THEN
    RAISE EXCEPTION 'A listing needs the Listing Agent''s approval and divieight''s approval before it is published.' USING ERRCODE = 'check_violation';
  END IF;
  IF _p.listing_agent_id IS NULL OR _p.listing_agent_id IS DISTINCT FROM _v.agent_id OR _p.listing_agent_engagement_status IS DISTINCT FROM 'accepted' THEN
    RAISE EXCEPTION 'A listing needs a Listing Agent who has approved it.' USING ERRCODE = 'check_violation';
  END IF;
  IF _p.listing_status::text IN ('system_lock', 'closing_ready', 'active') THEN
    RAISE EXCEPTION 'This listing is locked: the pod is full, so it can no longer be changed.' USING ERRCODE = 'check_violation';
  END IF;
  _f := _v.facts;
  PERFORM set_config('divieight.listing_write', 'publish:' || _v.id, true);
  UPDATE public.properties SET
    address = _f->>'address', city = _f->>'city', state = _f->>'state', zip = _f->>'zip', property_type = _f->>'property_type', usage_tag = _f->>'usage_tag',
    bedrooms = (_f->>'bedrooms')::numeric, bathrooms = (_f->>'bathrooms')::numeric, square_footage = (_f->>'square_footage')::numeric,
    amenities = COALESCE(NULLIF(_f->'amenities', 'null'::jsonb), '[]'::jsonb), listing_price = (_f->>'listing_price')::numeric, description = _f->>'description',
    status = 'listed', published_at = CASE WHEN status::text = 'listed' THEN COALESCE(published_at, now()) ELSE now() END,
    listing_rejection_reason = NULL, listing_rejected_at = NULL
  WHERE id = _p.id;
  DELETE FROM public.property_media m WHERE m.property_id = _p.id AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(_v.media) e WHERE e.value->>'id' = m.id::text);
  INSERT INTO public.property_media (id, property_id, url, media_type, caption, narrative, display_order)
    SELECT (value->>'id')::uuid, _p.id, value->>'url', value->>'media_type', value->>'caption', value->>'narrative', (value->>'display_order')::integer FROM jsonb_array_elements(_v.media)
  ON CONFLICT (id) DO UPDATE SET url = EXCLUDED.url, caption = EXCLUDED.caption, narrative = EXCLUDED.narrative, display_order = EXCLUDED.display_order
    WHERE property_media.property_id = _p.id;
  PERFORM set_config('divieight.listing_write', '', true);
  UPDATE public.listing_versions SET status = 'superseded' WHERE property_id = _p.id AND status = 'published';
  UPDATE public.listing_versions SET status = 'published', published_at = now() WHERE id = _v.id;
  RETURN jsonb_build_object('property_id', _p.id, 'kind', _v.kind);
END;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 5. The rules on every write, whoever is writing
-- ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.properties_two_approvals()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _how text := COALESCE(current_setting('divieight.listing_write', true), '');
  _browser boolean := auth.role() IN ('authenticated', 'anon');
BEGIN
  IF NEW.status::text = 'listed' AND (TG_OP = 'INSERT' OR OLD.status::text IS DISTINCT FROM 'listed') THEN
    IF NOT EXISTS (SELECT 1 FROM public.listing_versions v WHERE _how = 'publish:' || v.id AND v.property_id = NEW.id AND v.status = 'approved'
                     AND v.agent_approved_at IS NOT NULL AND v.admin_approved_at IS NOT NULL) THEN
      RAISE EXCEPTION 'A listing needs the Listing Agent''s approval and divieight''s approval before it is published.' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF _how <> '' THEN RETURN NEW; END IF;

  IF TG_OP = 'INSERT' THEN
    IF _browser THEN
      NEW.content_approval_status := 'not_submitted'; NEW.compliance_status := 'not_started'; NEW.published_at := NULL;
      NEW.listing_agent_id := NULL; NEW.listing_agent_engagement_status := 'none';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status::text = 'listed' AND public.listing_facts(NEW) IS DISTINCT FROM public.listing_facts(OLD) THEN
    RAISE EXCEPTION 'This listing is live. Send the change for approval: it appears once your Listing Agent and divieight have approved it.' USING ERRCODE = 'check_violation';
  END IF;
  IF _browser THEN
    IF OLD.status::text = 'listed' AND NEW.status::text <> 'listed' THEN
      RAISE EXCEPTION 'This listing is live. Contact divieight to take it down.' USING ERRCODE = 'check_violation';
    END IF;
    IF (NEW.content_approval_status, NEW.compliance_status, NEW.published_at, NEW.listing_agent_id, NEW.listing_agent_engagement_status, NEW.listing_rejection_reason)
       IS DISTINCT FROM (OLD.content_approval_status, OLD.compliance_status, OLD.published_at, OLD.listing_agent_id, OLD.listing_agent_engagement_status, OLD.listing_rejection_reason) THEN
      RAISE EXCEPTION 'Approvals and the Listing Agent are set by the platform, not by a direct change.' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  -- Approvals belong to the exact content: an edit to a listing that is waiting takes it back to the seller.
  IF OLD.status::text <> 'listed' AND public.listing_facts(NEW) IS DISTINCT FROM public.listing_facts(OLD)
     AND EXISTS (SELECT 1 FROM public.listing_versions v WHERE v.property_id = OLD.id AND v.status IN ('agent_review', 'admin_review', 'approved')) THEN
    PERFORM public.close_open_listing_version(OLD.id, 'The listing was edited after it was sent.');
    NEW.status := 'draft'; NEW.content_approval_status := 'not_submitted'; NEW.compliance_status := 'not_started';
  END IF;
  -- And to the agent who gave them: a new Listing Agent decides again.
  IF NEW.listing_agent_id IS DISTINCT FROM OLD.listing_agent_id THEN
    UPDATE public.listing_content_items i SET disposition = 'pending', original_content = COALESCE(revised_content, original_content), revised_content = NULL, reject_reason = NULL,
        decided_by_agent_id = NULL, decided_by_broker_id = NULL, decided_at = NULL, agent_unavailable = false, unavailability_note = NULL,
        queued_at = now(), reminder_first_sent_at = NULL, reminder_second_sent_at = NULL, stalled_at = NULL
      FROM public.listing_versions v WHERE v.id = i.version_id AND v.property_id = OLD.id AND v.status IN ('agent_review', 'admin_review', 'approved') AND i.disposition <> 'replaced';
    UPDATE public.listing_versions SET status = 'agent_review', agent_id = NULL, agent_approved_by = NULL, agent_approved_role = NULL, agent_approved_at = NULL, agent_comment = NULL,
        scanned_at = NULL, flagged_phrases = '{}', flagged_excerpts = '[]'::jsonb, admin_approved_by = NULL, admin_approved_at = NULL
      WHERE property_id = OLD.id AND status IN ('agent_review', 'admin_review', 'approved');
    IF FOUND AND NEW.status::text <> 'listed' THEN NEW.content_approval_status := 'pending'; NEW.compliance_status := 'not_started'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS properties_two_approvals ON public.properties;
CREATE TRIGGER properties_two_approvals BEFORE INSERT OR UPDATE ON public.properties FOR EACH ROW EXECUTE FUNCTION public.properties_two_approvals();

CREATE OR REPLACE FUNCTION public.property_media_two_approvals()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _ids uuid[] := CASE TG_OP WHEN 'INSERT' THEN ARRAY[NEW.property_id] WHEN 'DELETE' THEN ARRAY[OLD.property_id] ELSE ARRAY[OLD.property_id, NEW.property_id] END;
  _id uuid;
  _status text;
BEGIN
  IF COALESCE(current_setting('divieight.listing_write', true), '') <> '' THEN RETURN COALESCE(NEW, OLD); END IF;
  IF TG_OP = 'UPDATE' AND (NEW.property_id, NEW.url, NEW.media_type, NEW.caption, NEW.narrative, NEW.display_order)
     IS NOT DISTINCT FROM (OLD.property_id, OLD.url, OLD.media_type, OLD.caption, OLD.narrative, OLD.display_order) THEN RETURN NEW; END IF;
  FOREACH _id IN ARRAY _ids LOOP
    -- No row: the property itself is being deleted.
    SELECT status::text INTO _status FROM public.properties WHERE id = _id FOR UPDATE;
    IF _status = 'listed' THEN
      RAISE EXCEPTION 'This listing is live. Send the change for approval: it appears once your Listing Agent and divieight have approved it.' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM public.listing_versions v WHERE v.property_id = _id AND v.status IN ('agent_review', 'admin_review', 'approved')) THEN
      PERFORM public.close_open_listing_version(_id, 'The listing was edited after it was sent.');
      PERFORM set_config('divieight.listing_write', 'internal', true);
      UPDATE public.properties SET status = 'draft', content_approval_status = 'not_submitted', compliance_status = 'not_started' WHERE id = _id;
      PERFORM set_config('divieight.listing_write', '', true);
    END IF;
  END LOOP;
  RETURN COALESCE(NEW, OLD);
END;
$$;
DROP TRIGGER IF EXISTS property_media_two_approvals ON public.property_media;
CREATE TRIGGER property_media_two_approvals BEFORE INSERT OR UPDATE OR DELETE ON public.property_media FOR EACH ROW EXECUTE FUNCTION public.property_media_two_approvals();

-- A photo's file cannot be swapped or deleted while it is live or waiting for approval: the path would stay the same and the picture would not.
CREATE OR REPLACE FUNCTION public.listing_file_in_use(_path text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.property_media m JOIN public.properties p ON p.id = m.property_id WHERE m.url = _path AND p.status::text = 'listed')
      OR EXISTS (SELECT 1 FROM public.listing_versions v WHERE v.status IN ('agent_review', 'admin_review', 'approved') AND v.media @> jsonb_build_array(jsonb_build_object('url', _path)));
$$;
REVOKE ALL ON FUNCTION public.listing_file_in_use(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.listing_file_in_use(text) TO authenticated, service_role;
DROP POLICY IF EXISTS "Published listing files are not replaced" ON storage.objects;
CREATE POLICY "Published listing files are not replaced" ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (bucket_id <> 'property-media' OR NOT public.listing_file_in_use(name));
DROP POLICY IF EXISTS "Published listing files are not deleted" ON storage.objects;
CREATE POLICY "Published listing files are not deleted" ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
  USING (bucket_id <> 'property-media' OR NOT public.listing_file_in_use(name));

-- Only the server runs these: it has already checked who is signed in.
REVOKE ALL ON FUNCTION public.close_open_listing_version(uuid, text), public.submit_listing_version(uuid, uuid, jsonb, jsonb),
  public.decide_listing_item(uuid, text, text, text, text, text, uuid, uuid, uuid), public.return_listing_version(uuid, uuid, text, text),
  public.approve_listing_version(uuid, uuid), public.publish_listing_version(uuid), public.listing_media(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.close_open_listing_version(uuid, text), public.submit_listing_version(uuid, uuid, jsonb, jsonb),
  public.decide_listing_item(uuid, text, text, text, text, text, uuid, uuid, uuid), public.return_listing_version(uuid, uuid, text, text),
  public.approve_listing_version(uuid, uuid), public.publish_listing_version(uuid), public.listing_media(uuid) TO service_role;

-- ---------------------------------------------------------------------------------------------------------
-- 6. What exists today
-- ---------------------------------------------------------------------------------------------------------
INSERT INTO public.listing_versions (property_id, kind, status, facts, media, submitted_by, submitted_at, agent_id, published_at, note)
  SELECT p.id, 'earlier', 'published', public.listing_facts(p), public.listing_media(p.id), p.seller_id, COALESCE(p.published_at, p.created_at), p.listing_agent_id, p.published_at, 'Published under the earlier process.'
    FROM public.properties p WHERE p.status::text = 'listed' AND NOT EXISTS (SELECT 1 FROM public.listing_versions v WHERE v.property_id = p.id);
-- Only listings the seller had really sent; one that was only saved keeps its place in the seller's steps.
DO $$ DECLARE _r record; BEGIN
  FOR _r IN SELECT p.id, p.seller_id FROM public.properties p WHERE p.status::text = 'pending_review' AND p.content_approval_status <> 'not_submitted'
      AND COALESCE(p.listing_status::text, 'forming') = 'forming' AND NOT EXISTS (SELECT 1 FROM public.listing_versions v WHERE v.property_id = p.id) LOOP
    PERFORM public.submit_listing_version(_r.id, _r.seller_id);
  END LOOP;
END $$;

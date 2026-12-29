-- divieight: the buyer-side commission is at most 3%, and it is paid from the seller's proceeds at closing.
-- PRA v16 sections 7.5, 9.4 and 9.5; Listing Agreement section 8.3.
--
-- Run in the Supabase SQL editor AFTER authorization-commission.sql. Safe to run again.
--
-- New provisions, and any change to a rate, are held to the maximum. Provisions already on file are not changed: they stay readable and can be declined,
-- but one above the maximum can't become authorized. The last query lists them.

-- The one number. The code's copy is MAX_BUYER_SIDE_COMMISSION_PERCENT in src/lib/commission-item.ts.
CREATE OR REPLACE FUNCTION public.max_buyer_side_commission_percent() RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path = public AS $$ SELECT 3::numeric $$;

CREATE OR REPLACE FUNCTION public.guard_commission_item() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  is_new boolean := TG_OP = 'INSERT';
BEGIN
  -- A plain CHECK would also refuse declining an old row, so the rule looks at what is new or changed.
  IF NOT is_new THEN
    is_new := NEW.rate_percent IS DISTINCT FROM OLD.rate_percent
           OR NEW.funding_source IS DISTINCT FROM OLD.funding_source
           OR (NEW.status = 'authorized' AND OLD.status IS DISTINCT FROM 'authorized');
  END IF;
  IF is_new THEN
    IF NEW.rate_percent IS NULL OR NEW.rate_percent < 0 OR NEW.rate_percent > public.max_buyer_side_commission_percent() THEN
      RAISE EXCEPTION '%', 'The buyer-side commission can''t be more than ' || public.max_buyer_side_commission_percent() || '%.' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.funding_source IS DISTINCT FROM 'proceeds_at_closing' THEN
      RAISE EXCEPTION 'The buyer-side commission is always paid from the seller''s proceeds at closing.' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS guard_commission_item ON public.authorization_commission_items;
CREATE TRIGGER guard_commission_item BEFORE INSERT OR UPDATE ON public.authorization_commission_items
  FOR EACH ROW EXECUTE FUNCTION public.guard_commission_item();

-- For the administrator: provisions from before this rule. No rows means there is nothing to do.
SELECT i.id, i.request_id, i.rate_percent, i.funding_source, i.status, i.created_at
FROM public.authorization_commission_items i
WHERE i.rate_percent > public.max_buyer_side_commission_percent() OR i.funding_source <> 'proceeds_at_closing'
ORDER BY i.created_at;

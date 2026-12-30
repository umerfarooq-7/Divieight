-- Shares are held by people, in their own names: a W-9 of a buyer, or of a seller who keeps shares, is an individual's.
--
-- Run after: member-steps.sql and seller-w9.sql.
-- Safe to re-run. No W-9 is changed or deleted: forms already on file with another classification stay as they are.
--
-- What it does:
--   1. An individual taxpayer number (ITIN) can be saved, besides a Social Security number.
--   2. A new buyer W-9 must be "individual", with an SSN or an ITIN. The same for a seller who keeps shares.
--      A seller who sells every share can still be an LLC or a trust. Brokers have their own tables and are not touched.
--   3. The last query lists the forms on file with another classification. No rows is the good answer.
--
-- The setting in the code is ENTITY_BUYERS_ENABLED (src/lib/w9.ts). If companies are ever allowed as buyers, change it there and drop the two
-- triggers made here: DROP TRIGGER people_only_w9 ON public.member_w9; DROP TRIGGER people_only_w9 ON public.seller_w9;

ALTER TABLE public.member_w9 DROP CONSTRAINT IF EXISTS member_w9_tin_kind_check;
ALTER TABLE public.member_w9 ADD CONSTRAINT member_w9_tin_kind_check CHECK (tin_kind IN ('ssn', 'ein', 'itin'));
ALTER TABLE public.seller_w9 DROP CONSTRAINT IF EXISTS seller_w9_tin_kind_check;
ALTER TABLE public.seller_w9 ADD CONSTRAINT seller_w9_tin_kind_check CHECK (tin_kind IN ('ssn', 'ein', 'itin'));

CREATE OR REPLACE FUNCTION public.member_w9_people_only()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.tax_classification <> 'individual' OR NEW.tin_kind NOT IN ('ssn', 'itin') THEN
    RAISE EXCEPTION 'Shares are held by people, in their own names.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS people_only_w9 ON public.member_w9;
CREATE TRIGGER people_only_w9 BEFORE INSERT ON public.member_w9
  FOR EACH ROW EXECUTE FUNCTION public.member_w9_people_only();

CREATE OR REPLACE FUNCTION public.seller_w9_people_only()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF (NEW.tax_classification <> 'individual' OR NEW.tin_kind NOT IN ('ssn', 'itin'))
     AND (EXISTS (SELECT 1 FROM public.sellers s WHERE s.id = NEW.seller_id AND s.exit_type::text = 'hybrid_exit')
          OR EXISTS (SELECT 1 FROM public.properties p WHERE p.seller_id = NEW.seller_id AND p.exit_type::text = 'hybrid_exit')) THEN
    RAISE EXCEPTION 'Shares are held by people, in their own names.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS people_only_w9 ON public.seller_w9;
CREATE TRIGGER people_only_w9 BEFORE INSERT ON public.seller_w9
  FOR EACH ROW EXECUTE FUNCTION public.seller_w9_people_only();

SELECT 'buyer' AS filed_by, id, legal_name, tax_classification, tin_kind, signed_at FROM public.member_w9
 WHERE tax_classification <> 'individual' OR tin_kind = 'ein'
UNION ALL
SELECT 'seller who keeps shares', w.id, w.legal_name, w.tax_classification, w.tin_kind, w.signed_at FROM public.seller_w9 w
 WHERE (w.tax_classification <> 'individual' OR w.tin_kind = 'ein')
   AND (EXISTS (SELECT 1 FROM public.sellers s WHERE s.id = w.seller_id AND s.exit_type::text = 'hybrid_exit')
        OR EXISTS (SELECT 1 FROM public.properties p WHERE p.seller_id = w.seller_id AND p.exit_type::text = 'hybrid_exit'))
ORDER BY signed_at;

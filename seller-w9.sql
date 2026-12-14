-- divieight: W-9 for a seller who keeps shares (hybrid exit).
--
-- A seller who retains shares becomes a member of the property's LLC, like the buyers, and needs a K-1 each year. The buyers'
-- W-9 (member-steps.sql) is tied to an Account Member; a seller is not one, so theirs is kept here, built the same way.
--
-- The TIN lives only in seller_w9_tin_secrets, encrypted by the server (AES-256-GCM). That table has no client-facing policy and
-- no client grant: only the service role can read it. Run once in the Supabase SQL editor. Safe to re-run.

CREATE TABLE IF NOT EXISTS public.seller_w9 (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id uuid NOT NULL UNIQUE REFERENCES public.sellers(id),
  legal_name text NOT NULL CHECK (length(btrim(legal_name)) > 0),
  tax_classification text NOT NULL CHECK (tax_classification IN ('individual', 'c_corporation', 's_corporation', 'partnership', 'trust_estate', 'llc')),
  address text NOT NULL CHECK (length(btrim(address)) > 0),
  tin_kind text NOT NULL CHECK (tin_kind IN ('ssn', 'ein')),
  tin_last4 text NOT NULL CHECK (tin_last4 ~ '^[0-9]{4}$'),
  signed_name text NOT NULL CHECK (length(btrim(signed_name)) > 0),
  signed_at timestamptz NOT NULL DEFAULT now(),
  ip text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- The encrypted TIN: ciphertext, iv and auth tag, with the key version for rotation.
CREATE TABLE IF NOT EXISTS public.seller_w9_tin_secrets (
  w9_id uuid PRIMARY KEY,
  seller_id uuid NOT NULL UNIQUE REFERENCES public.sellers(id),
  ciphertext text NOT NULL,
  iv text NOT NULL,
  auth_tag text NOT NULL,
  key_version integer NOT NULL CHECK (key_version >= 1),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- A signed W-9 and its TIN are never changed or removed.
CREATE OR REPLACE FUNCTION public.seller_w9_append_only()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only.', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END;
$$;

DROP TRIGGER IF EXISTS seller_w9_append_only ON public.seller_w9;
CREATE TRIGGER seller_w9_append_only BEFORE UPDATE OR DELETE ON public.seller_w9 FOR EACH ROW EXECUTE FUNCTION public.seller_w9_append_only();
DROP TRIGGER IF EXISTS seller_w9_tin_secrets_append_only ON public.seller_w9_tin_secrets;
CREATE TRIGGER seller_w9_tin_secrets_append_only BEFORE UPDATE OR DELETE ON public.seller_w9_tin_secrets FOR EACH ROW EXECUTE FUNCTION public.seller_w9_append_only();

-- Access: everything is read and written by the server. No client role can touch either table.
REVOKE ALL ON public.seller_w9 FROM anon, authenticated;
REVOKE ALL ON public.seller_w9_tin_secrets FROM anon, authenticated;
GRANT SELECT, INSERT ON public.seller_w9 TO service_role;
GRANT SELECT, INSERT ON public.seller_w9_tin_secrets TO service_role;
REVOKE UPDATE, DELETE, TRUNCATE ON public.seller_w9 FROM service_role;
REVOKE UPDATE, DELETE, TRUNCATE ON public.seller_w9_tin_secrets FROM service_role;
ALTER TABLE public.seller_w9 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.seller_w9_tin_secrets ENABLE ROW LEVEL SECURITY;

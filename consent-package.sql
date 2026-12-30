-- Consent package of December 16, 2026. Run once in the Supabase SQL editor; safe to run again.
-- Run after: protect-buyer-status.sql, member-steps.sql, document-access.sql.
--
-- The Independent Professional Advice notice (Block 5) was the last document a buyer's browser could write by itself, for anyone on the account.
-- The server now records it for the person who accepts it, with the version and the SHA-256 of the text. So a buyer's browser writes no signed document at all.
-- Nothing already accepted or signed is changed.
DROP POLICY IF EXISTS "Buyers can create their own signed documents" ON public.signed_documents;

NOTIFY pgrst, 'reload schema';

-- Isolated candidate only. Not a production migration.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
ALTER TABLE public.invoices
    ADD COLUMN document_path TEXT,
    ADD COLUMN document_status TEXT;
COMMIT;

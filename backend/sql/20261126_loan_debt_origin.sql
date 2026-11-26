-- Ejecutar manualmente antes de iniciar la versión actualizada del backend.
-- Requiere las columnas de 20261125_loan_disbursement.sql, ya usadas por la versión anterior.
-- No reclasifica préstamos históricos ni modifica boletas o cuotas.
BEGIN;
ALTER TABLE public.loan
  ADD COLUMN IF NOT EXISTS debt_origin text,
  ADD COLUMN IF NOT EXISTS debt_concept text,
  ADD COLUMN IF NOT EXISTS supporting_document text,
  ADD COLUMN IF NOT EXISTS disbursement_medium text,
  ADD COLUMN IF NOT EXISTS disbursement_entity text,
  ADD COLUMN IF NOT EXISTS disbursement_reference text;
COMMIT;

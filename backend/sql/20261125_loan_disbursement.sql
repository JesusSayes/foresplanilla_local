-- Ejecutar manualmente antes de desplegar el código de desembolsos.
-- No infiere fechas, modalidades ni entrega de préstamos históricos.
BEGIN;
ALTER TABLE public.loan
  ADD COLUMN IF NOT EXISTS disbursement_date date,
  ADD COLUMN IF NOT EXISTS disbursement_method text,
  ADD COLUMN IF NOT EXISTS disbursement_confirmed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS disbursement_confirmed_date date,
  ADD COLUMN IF NOT EXISTS disbursement_payslip_id varchar(255),
  ADD COLUMN IF NOT EXISTS disbursement_applied_at timestamptz;
ALTER TABLE public.payslip
  ADD COLUMN IF NOT EXISTS loan_disbursement numeric(18,2) NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS loan_disbursement_payslip_idx
  ON public.loan (disbursement_payslip_id)
  WHERE disbursement_payslip_id IS NOT NULL;
-- No es UNIQUE: una boleta puede incorporar varios préstamos distintos.
COMMIT;

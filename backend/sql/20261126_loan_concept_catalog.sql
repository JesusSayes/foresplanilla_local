-- Ejecutar manualmente antes de desplegar. No cambia conceptos ni boletas históricas.
-- Requiere las columnas de los scripts anteriores de desembolsos y origen de deuda.
BEGIN;
ALTER TABLE public.loan
  ADD COLUMN IF NOT EXISTS disbursement_concept_id text,
  ADD COLUMN IF NOT EXISTS installment_concept_id text,
  ADD COLUMN IF NOT EXISTS purchase_concept_id text;
ALTER TABLE public.loantype
  ADD COLUMN IF NOT EXISTS disbursement_concept_id text,
  ADD COLUMN IF NOT EXISTS installment_concept_id text,
  ADD COLUMN IF NOT EXISTS purchase_concept_id text;
ALTER TABLE public.payroll_concept
  ADD COLUMN IF NOT EXISTS concept_function text,
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS affects_pension_base boolean;
ALTER TABLE public.payslip
  ADD COLUMN IF NOT EXISTS disbursement_paid_amount numeric(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pending_payment_amount numeric(18,2);
-- El saldo histórico se deriva del snapshot al leer: no se recalcula ni reescribe aquí.
COMMIT;

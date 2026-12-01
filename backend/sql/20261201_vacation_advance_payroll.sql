-- Ejecutar manualmente antes de usar el nuevo cálculo. No ejecutar desde la aplicación.
-- Requiere las tablas del SQL docs/sql/2026-10-10-main-payroll-supplements.sql
-- y concept_function del SQL backend/sql/20261126_loan_concept_catalog.sql.
BEGIN;
ALTER TABLE public.adelantogratificacion
  ADD COLUMN IF NOT EXISTS payment_period_month integer CHECK (payment_period_month BETWEEN 1 AND 12),
  ADD COLUMN IF NOT EXISTS payment_period_year integer CHECK (payment_period_year BETWEEN 1900 AND 9999),
  ADD COLUMN IF NOT EXISTS payment_payroll_type text DEFAULT 'Mensual' CHECK (payment_payroll_type IN ('Mensual', 'Adicional'));
-- No se asigna período a adelantos históricos: RR. HH. debe verificar si ya fueron pagados.
-- Las nuevas funciones de PayrollConcept se almacenan en concept_function (text), sin ALTER adicional.
COMMIT;

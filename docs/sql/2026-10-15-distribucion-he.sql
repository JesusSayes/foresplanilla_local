-- Ejecutar manualmente antes de desplegar. No convierte asistencias ni boletas existentes.
BEGIN;
CREATE TABLE IF NOT EXISTS public.attendance_overtime_distribution (
  attendance_record_id varchar(255) PRIMARY KEY REFERENCES public.attendance_record(id),
  payment_minutes_25 integer NOT NULL CHECK (payment_minutes_25 >= 0),
  payment_minutes_35 integer NOT NULL CHECK (payment_minutes_35 >= 0),
  reason text NOT NULL CHECK (length(trim(reason)) > 0),
  authorized_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT NOW(),
  payslip_id varchar(255) REFERENCES public.payslip(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX IF NOT EXISTS attendance_overtime_distribution_payslip_idx
  ON public.attendance_overtime_distribution(payslip_id);
COMMENT ON TABLE public.attendance_overtime_distribution IS
  'Minutos destinados a pago por asistencia y tasa; el saldo restante queda para compensación. Sin fila se conserva el flujo previo.';
COMMIT;
-- Si se ejecutó el SQL anterior por empleado, NO es necesario eliminar su columna.
-- overtime_payment_mode deja de utilizarse. No ejecutar DROP ni actualizar datos históricos.

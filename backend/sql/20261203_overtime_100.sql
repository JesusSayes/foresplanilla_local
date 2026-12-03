-- Ejecutar manualmente antes de usar HE al 100%. No requiere modificar Prisma.
BEGIN;
ALTER TABLE public.attendance_record
  ADD COLUMN IF NOT EXISTS overtime_hours_100 numeric NOT NULL DEFAULT 0
    CHECK (overtime_hours_100 >= 0);
ALTER TABLE public.horasextrasmanual
  ADD COLUMN IF NOT EXISTS overtime_hours_100 numeric NOT NULL DEFAULT 0
    CHECK (overtime_hours_100 >= 0),
  ADD COLUMN IF NOT EXISTS overtime_minutes_100 integer NOT NULL DEFAULT 0
    CHECK (overtime_minutes_100 BETWEEN 0 AND 59);
ALTER TABLE public.payslip
  ADD COLUMN IF NOT EXISTS overtime_hours_100 numeric NOT NULL DEFAULT 0
    CHECK (overtime_hours_100 >= 0);

-- Mantener la regla local de vacaciones también en generadores y recálculos
-- que escriben mediante el modelo Prisma anterior.
CREATE OR REPLACE FUNCTION public.clear_vacation_overtime_100()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'Vacaciones' OR
     (NEW.status = 'Justificado' AND NEW.notes LIKE 'Vacaciones aprobadas%') THEN
    NEW.overtime_hours_100 := 0;
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER attendance_vacation_overtime_100
BEFORE INSERT OR UPDATE ON public.attendance_record
FOR EACH ROW EXECUTE FUNCTION public.clear_vacation_overtime_100();
COMMIT;

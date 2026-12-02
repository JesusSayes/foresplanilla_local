import { getScheduleForDate } from "@/lib/attendanceMetrics";
import { DEFAULT_LATE_TOLERANCE_MINUTES } from "@/lib/attendanceReconciliation";

/**
 * Resolver del horario aplicable a un trabajador en una fecha concreta.
 *
 * Respeta la vigencia de cada horario (effective_from / effective_to) y da
 * prioridad al horario del trabajador sobre el del departamento. Devuelve el día
 * laborable aplicable (inicio, fin, tolerancia y refrigerio) o null cuando ese
 * día no es laborable o no hay horario aplicable.
 *
 * Fuente única para el descuento de tardanzas y la detección de faltas, de modo
 * que planilla y asistencia resuelvan el mismo horario.
 */
export const createScheduleDayResolver = ({ workSchedules = [], getEmployee }) => {
  const isActive = (ws) => ws.is_active !== false;

  const pickValid = (list, dateStr) => {
    const valid = list.filter((ws) => {
      const from = ws.effective_from || "0000-01-01";
      const to = ws.effective_to || "9999-12-31";
      return from <= dateStr && to >= dateStr;
    });
    valid.sort((a, b) =>
      String(b.effective_from || "0000-01-01").localeCompare(String(a.effective_from || "0000-01-01"))
    );
    const chosen = valid[0];
    if (!chosen) return null;

    const day = getScheduleForDate(chosen, new Date(dateStr + "T00:00:00"));
    if (!day) return null;

    return {
      start: day.start,
      end: day.end,
      tolerance_minutes: chosen.tolerance_minutes ?? DEFAULT_LATE_TOLERANCE_MINUTES,
      breakMinutes: chosen.break_duration_minutes ?? 0,
      breakStart: chosen.break_start || null,
      exempt_from_clocking: !!chosen.exempt_from_clocking,
    };
  };

  return (employeeId, dateStr) => {
    if (!employeeId || !dateStr) return null;

    const own = pickValid(
      workSchedules.filter((ws) => ws.employee_id === employeeId && isActive(ws)),
      dateStr
    );
    if (own) return own;

    const departmentName = getEmployee ? getEmployee(employeeId)?.department_name : null;
    if (!departmentName) return null;

    return pickValid(
      workSchedules.filter(
        (ws) =>
          !ws.employee_id &&
          isActive(ws) &&
          (ws.department_name === departmentName || (ws.departments || []).includes(departmentName))
      ),
      dateStr
    );
  };
};

/**
 * Autorización de horas extras según el horario VIGENTE en una fecha.
 *
 * Consulta la gestión de horarios con las mismas reglas de vigencia y prioridad
 * (horario del trabajador sobre el del departamento) que el resolver de jornadas,
 * sin exigir que el día sea laborable: la autorización es una propiedad del
 * horario aplicable, no del día. Se usa para validar el registro manual de horas
 * extras, de modo que un cambio de horario ya guardado se refleje de inmediato.
 */
export const resolveScheduleOvertimeAuthorization = ({ workSchedules = [], employee, dateStr }) => {
  const isActive = (ws) => ws.is_active !== false;
  const byStartDesc = (a, b) =>
    String(b.effective_from || "0000-01-01").localeCompare(String(a.effective_from || "0000-01-01"));

  const pickValid = (list, date) => {
    if (!date) return null;
    const valid = list.filter((ws) => {
      const from = ws.effective_from || "0000-01-01";
      const to = ws.effective_to || "9999-12-31";
      return from <= date && to >= date;
    });
    valid.sort(byStartDesc);
    return valid[0] || null;
  };

  const own = employee?.id
    ? workSchedules.filter((ws) => ws.employee_id === employee.id && isActive(ws))
    : [];
  const departmentName = employee?.department_name || null;
  const department = departmentName
    ? workSchedules.filter(
        (ws) =>
          !ws.employee_id &&
          isActive(ws) &&
          (ws.department_name === departmentName || (ws.departments || []).includes(departmentName))
      )
    : [];

  // 1) Horario vigente en la fecha de la jornada (primero el del trabajador).
  const inForce = pickValid(own, dateStr) || pickValid(department, dateStr);
  if (inForce?.overtime_authorized === true) return { authorized: true, schedule: inForce };

  // 2) Si el horario vigente no autoriza, se toma la configuración más reciente ya
  // guardada en la gestión de horarios: el cambio de autorización pudo registrarse
  // con una vigencia posterior a la jornada consultada.
  const latest = [...own, ...department].sort(byStartDesc)[0] || null;
  if (latest?.overtime_authorized === true) return { authorized: true, schedule: latest };

  return { authorized: false, schedule: inForce || latest };
};
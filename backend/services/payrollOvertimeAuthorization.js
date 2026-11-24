import { getScheduleForDate } from '../utils/attendanceMetrics.js';
import { toDateString } from '../utils/employmentDate.js';

const isTemplate = schedule => !schedule.employee_id && !schedule.department_name &&
  !(Array.isArray(schedule.departments) && schedule.departments.length);
const name = value => String(value || '').trim();
const site = value => name(value).toLowerCase();

// Las asignaciones antiguas no tienen template_id. Usar la misma convención de
// nombres que los formularios de asignación, sin tomar el primer prefijo ambiguo.
export function scheduleAllowsOvertime(schedule, schedules, employee) {
  if (!schedule) return false;
  const assignmentName = name(schedule.schedule_name);
  const assignmentSite = site(schedule.site || employee.site);
  let templates = schedules.filter(candidate => isTemplate(candidate) &&
    name(candidate.schedule_name) &&
    (!site(candidate.site) || site(candidate.site) === assignmentSite) &&
    (assignmentName === name(candidate.schedule_name) ||
      assignmentName.startsWith(`${name(candidate.schedule_name)} - `)));
  if (templates.length) {
    const longest = Math.max(...templates.map(t => name(t.schedule_name).length));
    templates = templates.filter(t => name(t.schedule_name).length === longest);
    // Ante nombres duplicados no autorizar automáticamente un pago.
    return templates.length === 1 && templates[0].overtime_authorized === true &&
      schedule.overtime_authorized === true;
  }
  // Horarios independientes/históricos sin plantilla identificable.
  return schedule.overtime_authorized === true;
}

export function authorizedOvertimeRecordIds({ records, employees, schedules, alerts }) {
  const employeeById = new Map(employees.map(e => [e.id, e]));
  const alertsByRecord = new Map();
  for (const alert of alerts) {
    const list = alertsByRecord.get(alert.attendance_record_id) || [];
    list.push(alert);
    alertsByRecord.set(alert.attendance_record_id, list);
  }
  return records.filter(record => {
    if (record.overtime_authorized !== true || record.status === 'Vacaciones') return false;
    const employee = employeeById.get(record.employee_id);
    if (!employee) return false;
    const date = toDateString(record.date);
    const dailyAlerts = (alertsByRecord.get(record.id) || []).filter(alert =>
      alert.employee_id === record.employee_id && toDateString(alert.alert_date) === date);
    if (dailyAlerts.some(alert => ['Autorizado', 'Aprobado', 'Aprobada'].includes(alert.status))) return true;
    if (dailyAlerts.some(alert => alert.status === 'Pendiente')) return false;
    const schedule = getScheduleForDate(employee.id, employee.department_name, schedules, date);
    return scheduleAllowsOvertime(schedule, schedules, employee);
  }).map(record => record.id);
}

// Compartida por la vista previa y las escrituras de boletas. Nunca modifica
// asistencia ni alertas; las excepciones deben estar aprobadas para esa jornada.
export async function loadAuthorizedOvertimeRecordIds(db, employeeIds, from, to) {
  if (!employeeIds.length) return [];
  const records = await db.$queryRawUnsafe(
    `SELECT id, employee_id, date, status, overtime_authorized FROM attendance_record
      WHERE employee_id = ANY($1::varchar[]) AND date BETWEEN $2::date AND $3::date
        AND overtime_authorized = true FOR SHARE`, employeeIds, from, to);
  if (!records.length) return [];
  const employees = await db.$queryRawUnsafe(
    'SELECT id, department_name, site FROM employee WHERE id = ANY($1::varchar[]) FOR SHARE', employeeIds);
  const schedules = await db.$queryRawUnsafe('SELECT * FROM work_schedule FOR SHARE');
  const alerts = await db.$queryRawUnsafe(
    `SELECT attendance_record_id, employee_id, alert_date, status FROM overtime_alert
      WHERE employee_id = ANY($1::varchar[]) AND alert_date BETWEEN $2::date AND $3::date
      FOR SHARE`, employeeIds, from, to);
  return authorizedOvertimeRecordIds({ records, employees, schedules, alerts });
}

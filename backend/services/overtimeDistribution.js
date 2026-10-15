import { hasApprovedVacation } from './vacationAttendance.js';
import { toDateString } from '../utils/employmentDate.js';

export const conflict = message => Object.assign(new Error(message), { status: 409 });
export const minutes = hours => Math.round(Number(hours || 0) * 60);

export async function getDistribution(db, recordId) {
  if (!recordId) return null;
  const rows = await db.$queryRawUnsafe(
    'SELECT * FROM public.attendance_overtime_distribution WHERE attendance_record_id = $1', recordId
  );
  return rows[0] || null;
}

export function overtimeBalance(record, distribution, pendingMinutes = 0) {
  let available25 = minutes(record.overtime_hours_25);
  let available35 = minutes(record.overtime_hours_35);
  // Esta compensación aún no se ha descontado de las métricas de asistencia.
  const active = record.tardiness_compensation_status === 'Activa'
    ? Number(record.tardiness_compensation_minutes || 0) : 0;
  const used25 = Math.min(available25, active);
  available25 -= used25;
  available35 = Math.max(0, available35 - (active - used25));
  const pay25 = distribution?.payment_minutes_25 || 0;
  const pay35 = distribution?.payment_minutes_35 || 0;
  if (pay25 > available25 || pay35 > available35) {
    throw conflict('Las HE cambiaron. Revise la distribución de pago y compensación de la jornada.');
  }
  return {
    payment_minutes_25: pay25, payment_minutes_35: pay35,
    available25, available35,
    compensation_available_minutes: Math.max(0, available25 + available35 - pay25 - pay35 - pendingMinutes),
  };
}

export async function pendingCompensationMinutes(db, id, excludeId) {
  const pending = await db.attendance_incident.findMany({ where: {
    attendance_record_id: id, incident_type: 'Compensación de Tardanza', status: 'Pendiente',
    ...(excludeId && { id: { not: excludeId } }),
  }, select: { hours_to_adjust: true } });
  return pending.reduce((sum, item) => sum + minutes(item.hours_to_adjust), 0);
}

export async function setDistribution(db, record, body, actor) {
  const allowed = ['payment_minutes_25', 'payment_minutes_35', 'reason'];
  if (Object.keys(body).some(key => !allowed.includes(key)) ||
      !Number.isSafeInteger(body.payment_minutes_25) || body.payment_minutes_25 < 0 ||
      !Number.isSafeInteger(body.payment_minutes_35) || body.payment_minutes_35 < 0 ||
      typeof body.reason !== 'string' || !body.reason.trim()) {
    throw Object.assign(new Error('Indique minutos enteros no negativos al 25% y 35%, y un motivo'), { status: 400 });
  }
  await db.$queryRawUnsafe('SELECT id FROM public.attendance_record WHERE id = $1 FOR UPDATE', record.id);
  const old = await getDistribution(db, record.id);
  if (old?.payslip_id) throw conflict('La distribución ya se utilizó en una boleta; no puede modificarse.');
  if (await hasApprovedVacation(db, record.employee_id, record.date)) {
    throw conflict('No se puede autorizar pago de HE durante vacaciones aprobadas');
  }
  const pending = await pendingCompensationMinutes(db, record.id);
  const balance = overtimeBalance(record, body, pending);
  if (body.payment_minutes_25 + body.payment_minutes_35 + pending > balance.available25 + balance.available35) {
    throw conflict('El pago solicitado utiliza horas reservadas por compensaciones pendientes');
  }
  // No cambiar retrospectivamente jornadas de una planilla ya calculada.
  const saved = await db.payslip.findFirst({ where: {
    employee_id: record.employee_id,
    OR: [
      { attendance_period_start: { lte: record.date }, attendance_period_end: { gte: record.date } },
      { attendance_period_start: null, year: new Date(record.date).getUTCFullYear(), month: new Date(record.date).getUTCMonth() + 1 },
    ],
    payroll_type: { not: 'Quincenal' },
  }, select: { id: true } });
  if (saved) throw conflict('Ya existe una boleta para esta jornada; revise su recálculo antes de distribuir HE.');
  const rows = await db.$queryRawUnsafe(
    `INSERT INTO public.attendance_overtime_distribution
       (attendance_record_id, payment_minutes_25, payment_minutes_35, reason, authorized_by)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (attendance_record_id) DO UPDATE SET
       payment_minutes_25 = EXCLUDED.payment_minutes_25,
       payment_minutes_35 = EXCLUDED.payment_minutes_35,
       reason = EXCLUDED.reason, authorized_by = EXCLUDED.authorized_by, updated_at = NOW()
     RETURNING *`, record.id, body.payment_minutes_25, body.payment_minutes_35, body.reason.trim(), actor
  );
  return { ...rows[0], ...balance };
}

export async function withOvertimeDistribution(db, records) {
  if (!records.length) return records;
  const rows = await db.$queryRawUnsafe(
    'SELECT * FROM public.attendance_overtime_distribution WHERE attendance_record_id = ANY($1::varchar[])', records.map(r => r.id)
  );
  const byId = new Map(rows.map(row => [row.attendance_record_id, row]));
  return records.map(record => {
    const distribution = byId.get(record.id);
    if (!distribution) return record;
    return { ...record, overtime_payment_configured: true,
      overtime_payment_hours_25: distribution.payment_minutes_25 / 60,
      overtime_payment_hours_35: distribution.payment_minutes_35 / 60,
    };
  });
}

// Para jornadas distribuidas, aprobar y descontar es una sola operación.
// El frontend recibe attendance_updated para no repetir el descuento.
export async function approveDistributedCompensation(db, id, updateData) {
  const existing = await db.attendance_incident.findUnique({ where: { id } });
  if (!existing || existing.incident_type !== 'Compensación de Tardanza') return null;
  await db.$queryRawUnsafe('SELECT id FROM public.attendance_record WHERE id = $1 FOR UPDATE', existing.attendance_record_id);
  const distribution = await getDistribution(db, existing.attendance_record_id);
  if (!distribution) return null;
  if (existing.status === 'Aprobada') return { ...existing, attendance_updated: true };
  if (existing.status !== 'Pendiente') throw conflict('Solo se puede aprobar una solicitud pendiente.');
  if (['attendance_record_id', 'employee_id', 'incident_date', 'hours_to_adjust', 'late_minutes_to_adjust', 'incident_type']
    .some(key => Object.hasOwn(updateData, key))) throw conflict('Edite la solicitud antes de aprobarla.');
  const record = await db.attendance_record.findUnique({ where: { id: existing.attendance_record_id } });
  if (!record || record.employee_id !== existing.employee_id) throw conflict('Asistencia de compensación inválida.');
  const pending = await pendingCompensationMinutes(db, record.id, existing.id);
  const balance = overtimeBalance(record, distribution, pending);
  const hoursMinutes = minutes(existing.hours_to_adjust);
  const late = Number(existing.late_minutes_to_adjust || 0);
  if (hoursMinutes < 0 || hoursMinutes > balance.compensation_available_minutes || late < 0 || late > Number(record.late_minutes || 0)) {
    throw conflict('La compensación excede el saldo que no está destinado a pago.');
  }
  const deduct25 = Math.min(hoursMinutes, balance.available25 - balance.payment_minutes_25);
  const deduct35 = hoursMinutes - deduct25;
  const updatedRecord = await db.attendance_record.update({ where: { id: record.id }, data: {
    overtime_hours_25: (minutes(record.overtime_hours_25) - deduct25) / 60,
    overtime_hours_35: (minutes(record.overtime_hours_35) - deduct35) / 60,
    late_minutes: Number(record.late_minutes || 0) - late,
    is_late: Number(record.late_minutes || 0) > late,
    status: 'Justificado', updated_date: new Date(),
    notes: `${record.notes ? record.notes + ' | ' : ''}Compensación aprobada: ${hoursMinutes} min HE y ${late} min tardanza`,
    manually_protected_fields: [...new Set([...(record.manually_protected_fields || []), 'overtime_hours_25', 'overtime_hours_35', 'late_minutes', 'is_late'])],
  } });
  const incident = await db.attendance_incident.update({ where: { id }, data: updateData });
  return { ...incident, attendance_updated: Boolean(updatedRecord) };
}

export async function validateDistributedRecordChange(db, record, changes) {
  const distribution = await getDistribution(db, record.id);
  if (!distribution) return;
  const next = { ...record, ...changes };
  if (next.employee_id !== record.employee_id || toDateString(next.date) !== toDateString(record.date)) {
    throw conflict('No se puede trasladar una asistencia que tiene una distribución de HE.');
  }
  const balance = overtimeBalance(next, distribution);
  const pending = await pendingCompensationMinutes(db, record.id);
  if (pending > balance.compensation_available_minutes) {
    throw conflict('La edición utiliza horas reservadas para compensaciones pendientes.');
  }
}

import { conflict, minutes, overtimeBalance } from './overtimeDistribution.js';
import { hasApprovedVacation } from './vacationAttendance.js';
import { toDateString } from '../utils/employmentDate.js';

function attendancePeriod(payslip) {
  const month = Number(payslip.month), year = Number(payslip.year);
  const validMonth = Number.isInteger(month) && month >= 1 && month <= 12 && Number.isInteger(year) && year >= 1900 && year <= 9999;
  const start = toDateString(payslip.attendance_period_start) || (validMonth ? `${year}-${String(month).padStart(2, '0')}-01` : null);
  const end = toDateString(payslip.attendance_period_end) || (validMonth ? new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10) : null);
  if (!start || !end || start > end) throw Object.assign(new Error('Indique un período de asistencia válido para la boleta'), { status: 400 });
  return { gte: new Date(`${start}T00:00:00Z`), lte: new Date(`${end}T00:00:00Z`) };
}

// Se valida y reserva la distribución dentro de la transacción de la boleta.
// Las jornadas sin distribución explícita conservan el flujo anterior.
export async function validateOvertimePaymentPolicy(db, payslips, { replaceExisting = false } = {}) {
  for (const payslip of payslips) {
    if (!payslip.employee_id) continue;
    const date = attendancePeriod(payslip);
    const distributions = await db.$queryRawUnsafe(
      `SELECT d.* FROM public.attendance_overtime_distribution d
       JOIN public.attendance_record a ON a.id = d.attendance_record_id
       WHERE a.employee_id = $1 AND a.date >= $2::date AND a.date <= $3::date
       ORDER BY d.attendance_record_id FOR UPDATE OF d`, payslip.employee_id, date.gte, date.lte
    );
    if (!distributions.length) continue;
    const records = await db.attendance_record.findMany({ where: { employee_id: payslip.employee_id, date } });
    const config = await db.payroll_config.findFirst({ where: { is_active: true } });
    const byId = new Map(distributions.map(d => [d.attendance_record_id, d]));
    let allowed25 = 0, allowed35 = 0;
    for (const record of records) {
      const distribution = byId.get(record.id);
      if (distribution) {
        overtimeBalance(record, distribution);
        if ((distribution.payment_minutes_25 || distribution.payment_minutes_35) &&
            await hasApprovedVacation(db, record.employee_id, record.date)) {
          throw conflict('La distribución incluye pago de HE durante vacaciones; debe revisarse.');
        }
        allowed25 += distribution.payment_minutes_25;
        allowed35 += distribution.payment_minutes_35;
      } else {
        const raw25 = Number(record.overtime_hours_25 || 0) * 60;
        const raw35 = Number(record.overtime_hours_35 || 0) * 60;
        const comp = config?.enable_tardiness_compensation && record.tardiness_compensation_status === 'Activa'
          ? Number(record.tardiness_compensation_minutes || 0) : 0;
        allowed25 += Math.max(0, raw25 - comp);
        allowed35 += Math.max(0, raw35 - Math.max(0, comp - raw25));
      }
    }
    // Las HE manuales existentes son un ingreso autorizado separado por período.
    const manual = await db.horasextrasmanual.findMany({ where: {
      employee_id: payslip.employee_id, month: Number(payslip.month), year: Number(payslip.year),
      payroll_type: payslip.payroll_type, status: 'Activo',
    } });
    for (const item of manual) {
      allowed25 += Number(item.overtime_hours_25 || 0) * 60 + Number(item.overtime_minutes_25 || 0);
      allowed35 += Number(item.overtime_hours_35 || 0) * 60 + Number(item.overtime_minutes_35 || 0);
    }
    allowed25 = Math.round(allowed25); allowed35 = Math.round(allowed35);
    const actual25 = minutes(payslip.overtime_hours_25), actual35 = minutes(payslip.overtime_hours_35);
    const actualTotal = minutes(payslip.overtime_hours);
    const hasPayment = Number(payslip.overtime_pay || 0) !== 0;
    if (![actual25, actual35, actualTotal].every(n => Number.isSafeInteger(n) && n >= 0) ||
        actual25 > allowed25 || actual35 > allowed35 || Math.abs(actualTotal - actual25 - actual35) > 1 ||
        (hasPayment && actual25 + actual35 === 0)) {
      throw conflict('La boleta incluye HE no destinadas a pago. Recalcule usando la distribución por jornada.');
    }
    if (actual25 + actual35 === 0) {
      // No basta con limpiar los campos si el resumen aún incluye ingresos de HE.
      let summary = payslip.calculation_summary;
      if (typeof summary === 'string') summary = JSON.parse(summary);
      const items = summary?.breakdown?.incomes?.items || [];
      if (items.some(item => Number(item.amount || 0) !== 0 &&
          (/horas extras/i.test(item.concept_category || '') || /horas extras/i.test(item.name || '') || /horas_extras_(25|35)/i.test(item.formula || '')))) {
        throw conflict('El resumen todavía contiene pagos de HE. Recalcule la boleta.');
      }
      if (payslip.id) await db.$queryRawUnsafe(
        'UPDATE public.attendance_overtime_distribution SET payslip_id = NULL WHERE payslip_id = $1 RETURNING attendance_record_id', payslip.id
      );
      continue;
    }
    // Se liquida el conjunto del período; evita consumir una jornada parcialmente
    // y después reutilizar la misma autorización en otra boleta.
    if (actual25 !== allowed25 || actual35 !== allowed35) throw conflict('Recalcule la totalidad de HE pagables del período.');
    if (!payslip.id) throw Object.assign(new Error('La boleta requiere un identificador'), { status: 400 });
    for (const distribution of distributions) {
      if (!distribution.payment_minutes_25 && !distribution.payment_minutes_35) continue;
      if (distribution.payslip_id && distribution.payslip_id !== payslip.id) {
        const previous = await db.payslip.findUnique({ where: { id: distribution.payslip_id } });
        if (!replaceExisting || !previous || previous.employee_id !== payslip.employee_id ||
            previous.month !== payslip.month || previous.year !== payslip.year || previous.payroll_type !== payslip.payroll_type) {
          throw conflict('Estas HE ya están incluidas en otra boleta.');
        }
      }
      await db.$queryRawUnsafe(
        'UPDATE public.attendance_overtime_distribution SET payslip_id = $1 WHERE attendance_record_id = $2 RETURNING attendance_record_id',
        payslip.id, distribution.attendance_record_id
      );
    }
  }
}

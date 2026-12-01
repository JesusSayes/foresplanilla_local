import { readConceptCatalog } from './loanConceptMetadata.js';
import { conceptDescription, normalizeConceptCode } from '../../src/lib/payrollConceptCatalog.js';

const sources = {
  venta_vacaciones: { table: 'ventavacaciones', statuses: ['Pendiente', 'Aprobada', 'Aplicada', 'Pagada'], type: 'payroll_type' },
  adelanto_gratificacion: { table: 'adelantogratificacion', statuses: ['Pendiente', 'Aprobado', 'Aplicado', 'Pagado'], type: 'payment_payroll_type' },
};
const fail = message => Object.assign(new Error(message), { status: 409 });
const itemsOf = p => p?.calculation_summary?.vacation_advance?.items || [];
const money = value => Math.round(Number(value) * 100);

// Se ejecuta dentro de la misma transacción que crea/reemplaza la boleta.
export async function applyVacationAdvances(db, payslips) {
  if (!payslips.some(p => itemsOf(p).length)) return;
  const catalog = await readConceptCatalog(db);
  const seen = new Set();
  for (const p of payslips) {
    let total = 0;
    for (const item of itemsOf(p)) {
      const spec = sources[item.source_type];
      const key = `${item.source_type}:${item.source_id}`;
      if (!spec || !item.source_id || seen.has(key)) throw fail('Origen de ingreso inválido o duplicado');
      seen.add(key);
      const [record] = await db.$queryRawUnsafe(`SELECT * FROM public.${spec.table} WHERE id = $1 FOR UPDATE`, item.source_id);
      if (!record || record.employee_id !== p.employee_id || !spec.statuses.includes(record.status) ||
          Number(record.payment_period_month) !== p.month || Number(record.payment_period_year) !== p.year ||
          (record[spec.type] || 'Mensual') !== p.payroll_type || p.payroll_type === 'Quincenal' ||
          (record.applied_to_payslip_id && record.applied_to_payslip_id !== p.id) ||
          !(money(record.amount) > 0) || money(record.amount) !== money(item.amount)) {
        throw fail('La venta o el adelanto cambió o ya pertenece a otra boleta. Recalcule la planilla.');
      }
      const concept = catalog.find(c => c.employee_id === 'general' && c.concept_function === item.source_type);
      if (!concept || concept.is_active === false || concept.concept_type !== 'Ingreso' ||
          !normalizeConceptCode(concept.concept_code) || !conceptDescription(concept) ||
          normalizeConceptCode(concept.concept_code) !== item.concept_code || conceptDescription(concept) !== item.concept_name ||
          (concept.applies_to_payroll_types?.length && !concept.applies_to_payroll_types.includes(p.payroll_type))) {
        throw fail('El concepto general cambió o no es compatible. Recalcule la planilla.');
      }
      total += money(item.amount);
      await db.$executeRawUnsafe(`UPDATE public.${spec.table} SET applied_to_payslip_id = $2, updated_date = CURRENT_TIMESTAMP WHERE id = $1`, record.id, p.id);
    }
    if (itemsOf(p).length && (money(p.calculation_summary.vacation_advance.total) !== total || p.calculation_summary.vacation_advance.count !== itemsOf(p).length)) throw fail('Detalle de ingresos inconsistente');
  }
}

export async function releaseVacationAdvances(db, payslips) {
  payslips = payslips.filter(p => itemsOf(p).length);
  if (!payslips.length) return;
  const ids = payslips.map(p => p.id);
  for (const { table } of Object.values(sources)) {
    const linked = await db.$queryRawUnsafe(`SELECT * FROM public.${table} WHERE applied_to_payslip_id = ANY($1::text[]) ORDER BY id FOR UPDATE`, ids);
    if (payslips.some(p => (itemsOf(p).length || linked.some(r => r.applied_to_payslip_id === p.id)) && (p.status !== 'Calculada' || p.digital_signature_url))) throw fail('No se puede reemplazar o eliminar una boleta cerrada con ventas o adelantos');
    await db.$executeRawUnsafe(`UPDATE public.${table} SET applied_to_payslip_id = NULL, updated_date = CURRENT_TIMESTAMP WHERE applied_to_payslip_id = ANY($1::text[])`, ids);
  }
}

export function guardVacationAdvanceUpdate(current, patch) {
  if (Object.hasOwn(patch, 'calculation_summary') && JSON.stringify(patch.calculation_summary?.vacation_advance) !== JSON.stringify(current.calculation_summary?.vacation_advance)) throw fail('Regenerar la boleta para cambiar las ventas o adelantos');
  if (itemsOf(current).length && ['employee_id', 'month', 'year', 'payroll_type', 'total_income', 'total_deductions', 'net_pay'].some(f => Object.hasOwn(patch, f) && String(patch[f]) !== String(current[f]))) throw fail('Regenerar la boleta para cambiar sus importes o período');
}

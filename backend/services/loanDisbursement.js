import { associationFields, readConceptCatalog } from "./loanConceptMetadata.js";
import { resolveConceptForFunction } from "../../src/lib/payrollConceptCatalog.js";
import {
  buildDisbursementEntry, buildDisbursementSummary, payslipDisbursementAmount,
  capitalIncludedInNet, payslipCapitalAmount, payslipPaidAmount, payslipPendingBalance,
  DISBURSEMENT_METHODS, DISBURSEMENT_METHOD_PAYROLL, DISBURSEMENT_METHOD_OUTSIDE,
  DEBT_ORIGINS, DEBT_ORIGIN_PURCHASE, DISBURSEMENT_MEDIUMS, CASH_MEDIUM, hasDisbursementData,
} from '../../src/lib/loanDisbursement.js';

const fail = message => Object.assign(new Error(message), { status: 409 });
const money = value => Math.round(Number(value || 0) * 100);
const iso = value => value instanceof Date ? value.toISOString().slice(0, 10) : value || null;
const fields = [...associationFields, 'debt_origin', 'debt_concept', 'supporting_document', 'disbursement_medium', 'disbursement_entity', 'disbursement_reference', 'disbursement_date', 'disbursement_method', 'disbursement_confirmed', 'disbursement_confirmed_date'];
const internalFields = ['disbursement_payslip_id', 'disbursement_applied_at'];
const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

// Columnas nuevas mediante SQL parametrizado: no requiere modificar el cliente Prisma.
export async function enrichLoans(db, loans) {
  const list = Array.isArray(loans) ? loans : loans ? [loans] : [];
  if (!list.length) return loans;
  const rows = await db.$queryRawUnsafe(`SELECT id, disbursement_concept_id, installment_concept_id, purchase_concept_id, debt_origin, debt_concept, supporting_document,
    disbursement_medium, disbursement_entity, disbursement_reference, disbursement_date, disbursement_method,
    disbursement_confirmed, disbursement_confirmed_date, disbursement_payslip_id,
    disbursement_applied_at FROM public.loan WHERE id = ANY($1::text[])`, list.map(l => l.id));
  const byId = new Map(rows.map(r => [r.id, r]));
  const enriched = list.map(l => ({ ...l, ...byId.get(l.id) }));
  return Array.isArray(loans) ? enriched : enriched[0];
}

export function splitLoanDisbursement(body) {
  if (internalFields.some(f => Object.hasOwn(body, f))) throw fail('La asociación a la boleta la administra la planilla.');
  const data = { ...body }, patch = {};
  for (const field of fields) {
    if (Object.hasOwn(data, field)) {
      patch[field] = data[field] === '' ? null : data[field];
      delete data[field];
    }
  }
  return { data, patch };
}

export function validateLoanDisbursement(current, body, patch, creating = false) {
  const next = { ...current, ...body, ...patch };
  if ((creating || Object.hasOwn(body, 'amount')) && (!Number.isFinite(Number(next.amount)) || money(next.amount) <= 0)) {
    throw fail('El capital del préstamo debe ser mayor a cero.');
  }
  const date = iso(next.disbursement_date), method = next.disbursement_method;
  const medium = next.disbursement_medium;
  const purchase = next.debt_origin === DEBT_ORIGIN_PURCHASE;
  for (const field of fields.filter(f => !['disbursement_confirmed', 'disbursement_date', 'disbursement_confirmed_date'].includes(f))) {
    if (next[field] != null && typeof next[field] !== 'string') throw fail('Los datos de la deuda deben ser texto.');
  }
  if (next.debt_origin && !DEBT_ORIGINS.includes(next.debt_origin)) throw fail('Origen de deuda inválido.');
  if (purchase) {
    if (!next.debt_concept?.trim() || !next.supporting_document?.trim()) throw fail('La compra requiere concepto y documento de sustento.');
    if (date || method || medium || next.disbursement_entity || next.disbursement_reference || next.disbursement_confirmed || next.disbursement_confirmed_date) {
      throw fail('Una compra sin entrega de dinero no admite datos de desembolso.');
    }
  } else if (medium) {
    if (!DISBURSEMENT_MEDIUMS.includes(medium) || !validDate(date) ||
        (medium !== CASH_MEDIUM && !next.disbursement_entity?.trim()) || !next.disbursement_reference?.trim()) {
      throw fail('Registre medio, fecha válida, entidad cuando corresponda y sustento del desembolso.');
    }
  } else if ((creating || date || method || next.debt_origin) && (!validDate(date) || !DISBURSEMENT_METHODS.includes(method))) {
    throw fail('Registre una fecha válida y un medio de desembolso.');
  }
  if (Object.hasOwn(patch, 'disbursement_confirmed') && typeof patch.disbursement_confirmed !== 'boolean') {
    throw fail('La confirmación debe ser un valor booleano.');
  }
  if (next.disbursement_confirmed && (!hasDisbursementData(next) || !validDate(iso(next.disbursement_confirmed_date)))) {
    throw fail('La entrega confirmada requiere datos de desembolso y fecha de confirmación.');
  }
  if (current?.disbursement_confirmed && (!next.disbursement_confirmed || iso(next.disbursement_confirmed_date) !== iso(current.disbursement_confirmed_date))) {
    throw fail('No se puede revertir ni cambiar una entrega ya confirmada.');
  }
  if (current?.disbursement_payslip_id && Object.hasOwn(patch, 'disbursement_concept_id') && patch.disbursement_concept_id !== current.disbursement_concept_id) throw fail('Regenerar la boleta calculada para cambiar su concepto de capital.');
  if (current?.disbursement_payslip_id || current?.disbursement_confirmed) {
    const changed = ['employee_id', 'amount', 'debt_origin', 'disbursement_medium', 'disbursement_entity', 'disbursement_reference', 'disbursement_date', 'disbursement_method'].some(f =>
      f === 'amount' ? money(next[f]) !== money(current[f]) : iso(next[f]) !== iso(current[f]));
    if (changed || next.is_deleted || next.status === 'Cancelado') {
      throw fail('El préstamo tiene un desembolso asociado o confirmado. No puede cambiarse ni eliminarse.');
    }
  }
}

export async function saveLoanDisbursement(db, id, patch) {
  const entries = Object.entries(patch).filter(([key]) => fields.includes(key));
  if (!entries.length) return;
  const casts = { disbursement_date: 'date', disbursement_confirmed_date: 'date', disbursement_confirmed: 'boolean', disbursement_method: 'text' };
  await db.$executeRawUnsafe(`UPDATE public.loan SET ${entries.map(([key], i) => `${key} = $${i + 2}::${casts[key] || 'text'}`).join(', ')} WHERE id = $1`, id, ...entries.map(([, value]) => value));
}

export const disbursementItems = p => p?.calculation_summary?.loan_disbursement?.items || [];
export function exposePayslipDisbursement(value) {
  if (Array.isArray(value)) return value.map(exposePayslipDisbursement);
  return value ? { ...value,
    loan_disbursement: capitalIncludedInNet(value) ? payslipCapitalAmount(value) : payslipDisbursementAmount(value),
    disbursement_paid_amount: payslipPaidAmount(value), pending_payment_amount: payslipPendingBalance(value),
  } : value;
}
export const stripDisbursementAmount = ({ loan_disbursement, disbursement_paid_amount, pending_payment_amount, ...data }) => data;

// Valida el snapshot contra el préstamo bloqueado y reclama la asociación dentro
// de la MISMA transacción serializable que crea la boleta y aplica sus cuotas.
export async function applyLoanDisbursements(db, payslips) {
  for (const p of payslips) {
    const modern = capitalIncludedInNet(p);
    const items = disbursementItems(p);
    if (!Array.isArray(items)) throw fail('Detalle de desembolso inválido.');
    if (!items.length) {
      if (Number(p.loan_disbursement || 0) !== 0 || Number(p.disbursement_paid_amount || 0) !== 0 || p.calculation_summary?.loan_disbursement) throw fail('El desembolso requiere detalle de préstamos.');
      continue;
    }
    if (p.payroll_type !== 'Mensual') throw fail('Los desembolsos se incorporan únicamente en la planilla mensual.');
    const ids = items.map(i => i.loan_id);
    if (ids.some(id => typeof id !== 'string' || !id) || new Set(ids).size !== ids.length) throw fail('Detalle de préstamos duplicado o inválido.');
    const loans = await db.$queryRawUnsafe('SELECT * FROM public.loan WHERE id = ANY($1::text[]) ORDER BY id FOR UPDATE', ids);
    const byId = new Map(loans.map(l => [l.id, l]));
    const canonical = [];
    const catalog = modern ? await readConceptCatalog(db) : [];
    for (const item of items) {
      const loan = byId.get(item.loan_id);
      const date = iso(loan?.disbursement_date);
      if (!loan || loan.employee_id !== p.employee_id || loan.is_deleted || loan.status === 'Cancelado' ||
          !date || Number(date.slice(0, 4)) !== Number(p.year) || Number(date.slice(5, 7)) !== Number(p.month) ||
          !hasDisbursementData(loan) || !Number.isFinite(Number(loan.amount)) || money(loan.amount) <= 0) {
        throw fail('El préstamo o el período del desembolso cambió. Recalcule la planilla.');
      }
      if (loan.disbursement_payslip_id && loan.disbursement_payslip_id !== p.id) throw fail('Otra boleta ya incorporó el desembolso. Recalcule la planilla.');
      if (!modern && (loan.disbursement_medium || loan.disbursement_method === DISBURSEMENT_METHOD_OUTSIDE) && !loan.disbursement_confirmed) throw fail('Confirme la entrega fuera de planilla antes de incorporarla.');
      let concept;
      if (modern) {
        const resolved = resolveConceptForFunction(catalog, loan.disbursement_concept_id, 'prestamo_entrega');
        if (resolved.error) throw fail(resolved.error);
        concept = resolved.concept;
        if (item.concept_id !== concept.id || item.concept_code !== concept.concept_code || item.concept_name !== concept.concept_name) throw fail('El concepto del préstamo cambió. Recalcule la planilla.');
      }
      const entry = buildDisbursementEntry({ ...loan, disbursement_date: date }, concept);
      if (money(item.amount) !== money(entry.amount) || item.method !== entry.method || item.date !== date || item.includes_in_payment !== entry.includes_in_payment ||
          ['medium', 'entity', 'reference'].some(key => (item[key] || '') !== entry[key])) {
        throw fail('Los datos del desembolso cambiaron. Actualice la vista previa.');
      }
      canonical.push(entry);
    }
    const paidAmount = modern ? canonical.filter(i => i.confirmed).reduce((sum, i) => sum + money(i.amount), 0) / 100 : 0;
    const summary = buildDisbursementSummary(canonical, { includedInNet: modern, paidAmount });
    if (modern) {
      const incomes = p.calculation_summary?.breakdown?.incomes?.items || [];
      const capitalRows = incomes.filter(i => i.concept_function === 'prestamo_entrega');
      const sum = rows => rows.reduce((total, i) => total + money(i.amount), 0);
      if (sum(capitalRows) !== sum(canonical) || sum(incomes) !== money(p.total_income) || money(p.net_pay) !== money(p.total_income) - money(p.total_deductions)) throw fail('El capital, los ingresos y el neto de la boleta no coinciden.');
      for (const id of new Set(canonical.map(i => i.concept_id))) {
        if (sum(capitalRows.filter(i => i.concept_id === id)) !== sum(canonical.filter(i => i.concept_id === id))) throw fail('El desglose del capital no coincide con sus conceptos.');
      }
      if (money(p.disbursement_paid_amount) !== money(paidAmount) || money(p.pending_payment_amount) !== money(p.net_pay) - money(paidAmount)) throw fail('La entrega cambió. Recalcule el saldo pendiente de abono.');
    }
    if (p.loan_disbursement != null && money(p.loan_disbursement) !== money(summary.amount)) throw fail('El total del desembolso no coincide con su detalle.');
    p.calculation_summary = { ...p.calculation_summary, loan_disbursement: summary };
    p.loan_disbursement = summary.amount;
    p.disbursement_paid_amount = paidAmount;
    p.pending_payment_amount = payslipPendingBalance(p);
    for (const id of ids) {
      await db.$executeRawUnsafe(`UPDATE public.loan SET disbursement_payslip_id = $2,
        disbursement_applied_at = NOW(), updated_date = NOW() WHERE id = $1`, id, p.id);
    }
    await db.$executeRawUnsafe(`UPDATE public.payslip SET loan_disbursement = $2::numeric,
      calculation_summary = $3::jsonb, disbursement_paid_amount = $4::numeric, pending_payment_amount = $5::numeric
      WHERE id = $1`, p.id, summary.amount, JSON.stringify(p.calculation_summary), paidAmount, p.pending_payment_amount);
  }
}

export async function releaseLoanDisbursements(db, payslips) {
  if (!payslips.length) return;
  const ids = payslips.map(p => p.id);
  const loans = await db.$queryRawUnsafe('SELECT * FROM public.loan WHERE disbursement_payslip_id = ANY($1::text[]) ORDER BY id FOR UPDATE', ids);
  if (payslips.some(p => (disbursementItems(p).length || Number(p.loan_disbursement) > 0 || loans.some(l => l.disbursement_payslip_id === p.id)) &&
      (p.status !== 'Calculada' || p.digital_signature_url))) throw fail('No se puede eliminar ni reemplazar una boleta de desembolso aprobada, pagada o firmada.');
  if (loans.some(l => !capitalIncludedInNet(payslips.find(p => p.id === l.disbursement_payslip_id)) && l.disbursement_method === DISBURSEMENT_METHOD_PAYROLL && l.disbursement_confirmed &&
      !disbursementItems(payslips.find(p => p.id === l.disbursement_payslip_id))
        .some(item => item.loan_id === l.id && item.includes_in_payment === false))) {
    throw fail('El desembolso por planilla ya fue entregado. No puede liberarse para otro pago.');
  }
  await db.$executeRawUnsafe(`UPDATE public.loan SET disbursement_payslip_id = NULL,
    disbursement_applied_at = NULL, updated_date = NOW() WHERE disbursement_payslip_id = ANY($1::text[])`, ids);
}

export function guardDisbursementUpdate(current, patch) {
  const has = disbursementItems(current).length || Number(current.loan_disbursement) > 0;
  const next = { ...current, ...patch };
  // Las correcciones monetarias requieren eliminar/regenerar una boleta calculada.
  if (has && ['employee_id', 'month', 'year', 'payroll_type', 'loan_disbursement', 'net_pay', 'total_income', 'total_deductions', 'disbursement_paid_amount', 'pending_payment_amount'].some(f =>
      Object.hasOwn(patch, f) && String(patch[f]) !== String(exposePayslipDisbursement(current)[f]))) throw fail('Regenerar la boleta para modificar su desembolso.');
  if (JSON.stringify(disbursementItems(next)) !== JSON.stringify(disbursementItems(current)) ||
      JSON.stringify(next.calculation_summary?.loan_disbursement) !== JSON.stringify(current.calculation_summary?.loan_disbursement) ||
      (!has && Number(patch.loan_disbursement || 0) !== 0)) throw fail('El desembolso solo se incorpora al generar la boleta.');
  if (has && current.status !== 'Calculada' && patch.status === 'Calculada') throw fail('No se puede reabrir una boleta con desembolso aprobado o pagado.');
}

// Confirmar capital ya incorporado no cambia ingresos, neto ni conceptos históricos.
// Solo actualiza su aplicación al saldo, dentro de la transacción del préstamo.
export async function syncConfirmedDisbursement(db, current, patch) {
  if (!current.disbursement_payslip_id || current.disbursement_confirmed || patch.disbursement_confirmed !== true) return;
  const [p] = await db.$queryRawUnsafe('SELECT * FROM public.payslip WHERE id = $1 FOR UPDATE', current.disbursement_payslip_id);
  if (!p || !capitalIncludedInNet(p)) return;
  if (p.status === 'Pagada') throw fail('La boleta ya está pagada. No registre una segunda entrega del capital.');
  const items = disbursementItems(p).map(item => item.loan_id === current.id ? { ...item, confirmed: true } : item);
  const paid = items.filter(i => i.confirmed).reduce((sum, i) => sum + money(i.amount), 0) / 100;
  const summary = { ...p.calculation_summary, loan_disbursement: { ...p.calculation_summary.loan_disbursement, items, paid_amount: paid } };
  await db.$executeRawUnsafe(`UPDATE public.payslip SET calculation_summary = $2::jsonb,
    disbursement_paid_amount = $3::numeric, pending_payment_amount = $4::numeric, updated_date = NOW() WHERE id = $1`,
    p.id, JSON.stringify(summary), paid, (money(p.net_pay) - money(paid)) / 100);
}

// Desembolso de préstamos en planilla.
//
// El capital del préstamo (Loan.amount) es un concepto distinto de la cuota
// descontada (Payslip.loan_deduction):
//   - "Por planilla": el capital se entrega junto con la boleta del período y se
//     suma una sola vez al importe que recibe el trabajador (Payslip.loan_disbursement).
//     No es remuneración: no entra en total_income ni en las bases de aportes,
//     retenciones o beneficios.
//   - "Entregado fuera de planilla": la boleta solo informa el desembolso; no se
//     suma al neto.
//
// El período se determina por la fecha de desembolso (no por el inicio de cuotas
// ni por el rango de asistencia). Un mismo préstamo se incorpora en una sola
// boleta: la asociación Loan.disbursement_payslip_id lo garantiza, incluso ante
// regeneraciones o solicitudes concurrentes.

import { base44 } from "@/api/base44Client";
import { safePayrollNumber, roundMoney } from "@/lib/payrollUtils";

export const DISBURSEMENT_METHOD_PAYROLL = "Por planilla";
export const DISBURSEMENT_METHOD_OUTSIDE = "Entregado fuera de planilla";
export const DISBURSEMENT_METHODS = [DISBURSEMENT_METHOD_PAYROLL, DISBURSEMENT_METHOD_OUTSIDE];

// Un préstamo tiene datos de desembolso cuando se registraron fecha y modalidad.
// Los préstamos históricos se dejan vacíos a propósito: no se completan solos.
export const hasDisbursementData = (loan) =>
  Boolean(loan && loan.disbursement_date && loan.disbursement_method);

// Mes y año del desembolso, leídos de la fecha como calendario estricto
// (YYYY-MM-DD) para no desplazar el período por zona horaria.
export const disbursementPeriod = (dateStr) => {
  const match = /^(\d{4})-(\d{2})/.exec(String(dateStr || ""));
  if (!match) return null;
  return { year: parseInt(match[1], 10), month: parseInt(match[2], 10) };
};

const samePayroll = (payslip, ctx) =>
  Boolean(payslip) &&
  payslip.month === ctx.month &&
  payslip.year === ctx.year &&
  payslip.payroll_type === ctx.payrollType &&
  payslip.employee_id === ctx.employeeId;

// Una boleta "Calculada" se reemplaza al regenerar la planilla; una aprobada o
// pagada es histórica y conserva su contenido.
const isReplaceable = (payslip) => Boolean(payslip) && payslip.status === "Calculada";

// Copia del desembolso guardada en la boleta (calculation_summary.loan_disbursement).
// Compatible con boletas antiguas que solo tienen el importe en loan_disbursement.
export const payslipDisbursementItems = (payslip) => {
  const stored = payslip?.calculation_summary?.loan_disbursement;
  if (Array.isArray(stored?.items) && stored.items.length > 0) return stored.items;
  if (stored?.loan_id) return [stored];
  const amount = roundMoney(safePayrollNumber(payslip?.loan_disbursement));
  if (amount > 0) {
    return [{
      loan_id: "",
      loan_amount: amount,
      amount,
      date: "",
      method: DISBURSEMENT_METHOD_PAYROLL,
      includes_in_payment: true,
      confirmed: false,
    }];
  }
  return [];
};

const sumItems = (items = []) =>
  roundMoney(items.reduce((sum, item) => sum + Math.abs(safePayrollNumber(item.amount)), 0));

// Capital incorporado al importe que se entrega al trabajador (por planilla).
export const payslipDisbursementAmount = (payslip) =>
  sumItems(payslipDisbursementItems(payslip).filter(i => i.includes_in_payment));

// Capital solo informativo (entregado fuera de planilla): no se suma al neto.
export const payslipInformativeDisbursement = (payslip) =>
  sumItems(payslipDisbursementItems(payslip).filter(i => !i.includes_in_payment));

// Importe que recibe el trabajador: neto de la boleta + capital desembolsado por
// planilla. Es el único punto donde el capital se suma, una sola vez.
export const payslipTotalToDeliver = (payslip) =>
  roundMoney(safePayrollNumber(payslip?.net_pay) + payslipDisbursementAmount(payslip));

export const buildDisbursementEntry = (loan) => {
  const amount = roundMoney(safePayrollNumber(loan?.amount));
  const method = loan?.disbursement_method || "";
  const confirmed = Boolean(loan?.disbursement_confirmed);
  return {
    loan_id: loan?.id || "",
    loan_amount: amount,
    amount,
    date: loan?.disbursement_date || "",
    method,
    // Solo se suma al pago cuando la entrega es por planilla y todavía no está
    // confirmada. Una entrega ya confirmada se informa en la boleta: el capital
    // no se vuelve a pagar, pero tampoco desaparece de la boleta del período.
    includes_in_payment: method === DISBURSEMENT_METHOD_PAYROLL && !confirmed,
    confirmed,
  };
};

// Etiqueta del efecto en el pago, compartida por la vista previa, la impresión,
// el PDF y el Excel. Un préstamo confirmado conserva su modalidad original y se
// informa como ya entregado, aunque esa modalidad sea "Por planilla".
export const disbursementEffectLabel = (item) => {
  if (item?.includes_in_payment) return "Se suma al total a entregar";
  if (item?.confirmed || item?.method === DISBURSEMENT_METHOD_PAYROLL) return "Préstamo ya entregado — informativo";
  return "Informativo: no se suma al neto";
};

// Resumen que se guarda en la boleta: préstamo, fecha, modalidad y monto.
export const buildDisbursementSummary = (items = []) => {
  if (!Array.isArray(items) || items.length === 0) return null;
  const inPayment = items.filter(i => i.includes_in_payment);
  // Se conserva la modalidad original registrada en el préstamo: un desembolso
  // confirmado "Por planilla" no se reclasifica como entregado fuera de planilla.
  const methods = [...new Set(items.map(i => i.method).filter(Boolean))];
  return {
    date: items[0].date || "",
    method: methods.length === 1 ? methods[0] : "",
    amount: sumItems(inPayment),
    informative_amount: sumItems(items.filter(i => !i.includes_in_payment)),
    includes_in_payment: inPayment.length > 0,
    items,
  };
};

// Desembolsos que corresponden al período calculado y todavía no están incorporados
// en otra boleta. Devuelve { [employee_id]: [desembolso] }.
export const buildDisbursementsByEmployee = ({ loans = [], payslips = [], month, year, payrollType }) => {
  const byEmployee = {};
  (loans || []).forEach(loan => {
    if (!loan || loan.is_deleted || !hasDisbursementData(loan)) return;
    const period = disbursementPeriod(loan.disbursement_date);
    if (!period || period.month !== month || period.year !== year) return;

    const ctx = { month, year, payrollType, employeeId: loan.employee_id };

    // Ya incorporado en una boleta vigente: no repetirlo. Si esa boleta ya no
    // existe (asociación huérfana) la comprobación no bloquea, para que el capital
    // confirmado se siga informando en la boleta del período del desembolso.
    if (loan.disbursement_payslip_id) {
      const owner = (payslips || []).find(p => p.id === loan.disbursement_payslip_id);
      if (owner && (!isReplaceable(owner) || !samePayroll(owner, ctx))) return;
    }

    // Respaldo: si otra boleta ya contiene este desembolso, no repetirlo.
    const alreadyInOtherPayslip = (payslips || []).some(p => {
      if (samePayroll(p, ctx) && isReplaceable(p)) return false;
      return payslipDisbursementItems(p).some(i => i.loan_id === loan.id);
    });
    if (alreadyInOtherPayslip) return;

    if (!byEmployee[loan.employee_id]) byEmployee[loan.employee_id] = [];
    byEmployee[loan.employee_id].push(buildDisbursementEntry(loan));
  });
  return byEmployee;
};

// Asocia el desembolso a la boleta que lo incorpora. Es un reclamo verificado:
// se escribe solo si el préstamo no tiene boleta responsable y se confirma quién
// quedó como dueño, de modo que dos solicitudes concurrentes no lo dupliquen.
export const claimLoanDisbursement = async (loanId, payslipId) => {
  if (!loanId || !payslipId) return false;
  const loan = await base44.entities.Loan.get(loanId);
  if (!loan || loan.is_deleted) return false;
  if (loan.disbursement_payslip_id && loan.disbursement_payslip_id !== payslipId) return false;

  await base44.entities.Loan.update(loanId, {
    disbursement_payslip_id: payslipId,
    disbursement_applied_at: new Date().toISOString(),
  });

  const after = await base44.entities.Loan.get(loanId);
  return after?.disbursement_payslip_id === payslipId;
};

// Asocia los desembolsos de las boletas recién creadas. Si otra boleta se hizo
// responsable de alguno, se retira de esta para no entregar el capital dos veces.
export const settleLoanDisbursements = async (payslips = []) => {
  for (const payslip of payslips || []) {
    if (!payslip?.id) continue;
    const items = payslipDisbursementItems(payslip);
    if (items.length === 0) continue;

    const claimed = [];
    for (const item of items) {
      const ok = await claimLoanDisbursement(item.loan_id, payslip.id);
      if (ok) claimed.push(item);
    }
    if (claimed.length === items.length) continue;

    const summary = payslip.calculation_summary || {};
    await base44.entities.Payslip.update(payslip.id, {
      loan_disbursement: sumItems(claimed.filter(i => i.includes_in_payment)),
      calculation_summary: {
        ...summary,
        loan_disbursement: buildDisbursementSummary(claimed),
      },
    });
  }
};

// Libera la asociación de las boletas indicadas para que el desembolso pueda
// incorporarse a la nueva boleta. Solo aplica a boletas "Calculada": una boleta
// aprobada o pagada conserva su asociación, y la confirmación de la entrega
// (disbursement_confirmed) nunca se revierte.
export const releaseLoanDisbursements = async (entries = []) => {
  // Acepta boletas completas o sus ids (en la eliminación individual solo se
  // conoce el id). Solo las boletas "Calculada" liberan su asociación.
  const ids = [];
  for (const entry of entries || []) {
    if (!entry) continue;
    const payslip = typeof entry === "string" ? await base44.entities.Payslip.get(entry) : entry;
    if (payslip?.id && payslip.status === "Calculada") ids.push(payslip.id);
  }
  if (ids.length === 0) return 0;

  const linked = await base44.entities.Loan.filter({ disbursement_payslip_id: { $in: ids } });
  if (linked.length === 0) return 0;

  await base44.entities.Loan.bulkUpdate(
    linked.map(loan => ({ id: loan.id, disbursement_payslip_id: "" }))
  );
  return linked.length;
};
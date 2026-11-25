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

import { safePayrollNumber, roundMoney } from "./payrollUtils.js";

export const DISBURSEMENT_METHOD_PAYROLL = "Por planilla";
export const DISBURSEMENT_METHOD_OUTSIDE = "Entregado fuera de planilla";
export const DISBURSEMENT_METHODS = [DISBURSEMENT_METHOD_PAYROLL, DISBURSEMENT_METHOD_OUTSIDE];

// Un préstamo tiene datos de desembolso cuando se registraron fecha y modalidad.
// Los préstamos históricos se dejan vacíos a propósito: no se completan solos.
export const hasDisbursementData = (loan) =>
  Boolean(loan && loan.disbursement_date && DISBURSEMENT_METHODS.includes(loan.disbursement_method));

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

// Capital solo informativo (entrega externa o ya confirmada): no se suma al neto.
export const payslipInformativeDisbursement = (payslip) =>
  sumItems(payslipDisbursementItems(payslip).filter(i => !i.includes_in_payment));

// Importe que recibe el trabajador: neto de la boleta + capital desembolsado por
// planilla. Es el único punto donde el capital se suma, una sola vez.
export const payslipTotalToDeliver = (payslip) =>
  roundMoney(safePayrollNumber(payslip?.net_pay) + payslipDisbursementAmount(payslip));

// Una entrega confirmada se informa sin generar un segundo pago. Las boletas
// ya emitidas conservan su snapshot, aunque después se confirme la entrega.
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
  if (payrollType !== "Mensual") return byEmployee;
  (loans || []).forEach(loan => {
    if (!loan || loan.is_deleted || loan.status === "Cancelado" || !hasDisbursementData(loan)) return;
    if (loan.disbursement_method === DISBURSEMENT_METHOD_OUTSIDE && !loan.disbursement_confirmed) return;
    const period = disbursementPeriod(loan.disbursement_date);
    if (!period || period.month !== month || period.year !== year) return;

    const ctx = { month, year, payrollType, employeeId: loan.employee_id };

    // Ya incorporado en una boleta que no se va a reemplazar: no repetirlo.
    if (loan.disbursement_payslip_id) {
      const owner = (payslips || []).find(p => p.id === loan.disbursement_payslip_id);
      if (!owner || !isReplaceable(owner) || !samePayroll(owner, ctx)) return;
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

// La asociación y liberación se realizan en la transacción del servidor que guarda o elimina la boleta.

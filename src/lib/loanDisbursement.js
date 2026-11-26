// Entrega de capital de préstamos en planilla.
//
// El capital entregado es un INGRESO de la boleta del período al que corresponde la
// entrega: se muestra con el código y la descripción del concepto asociado y
// participa UNA sola vez en el neto de la boleta. Es distinto de la cuota descontada
// (Payslip.loan_deduction), que es un descuento.
//
// Neto de la boleta, pagos ya realizados y saldo pendiente de abono son tres cosas
// distintas:
//   - net_pay: neto documental (incluye el capital cuando corresponde).
//   - disbursement_paid_amount: capital ya entregado e imputado a esa boleta.
//   - pending_payment_amount: net_pay − entregado = lo que falta abonar.
// Confirmar una entrega no quita el ingreso ni reduce el neto: solo el saldo.
//
// El medio, la entidad, la fecha y la referencia NO determinan si el capital entra
// en la boleta. Lo determina la entrega registrada en el período y su asociación
// explícita con el concepto de ingreso del catálogo.
//
// "Por planilla" y "Entregado fuera de planilla" son modalidades históricas: no
// identifican medio ni entidad y no se usan en registros nuevos.
//
// Un mismo desembolso se incorpora en una sola boleta: la asociación
// Loan.disbursement_payslip_id lo garantiza, incluso ante regeneraciones.

import { base44 } from "@/api/base44Client";
import { safePayrollNumber, roundMoney } from "@/lib/payrollUtils";
import { resolveConceptForFunction } from "@/lib/payrollConceptCatalog";

// Modalidades históricas: no identifican medio ni entidad. Se conservan para no
// reclasificar registros anteriores y no se ofrecen en el formulario nuevo.
export const DISBURSEMENT_METHOD_PAYROLL = "Por planilla";
export const DISBURSEMENT_METHOD_OUTSIDE = "Entregado fuera de planilla";
export const DISBURSEMENT_METHODS = [DISBURSEMENT_METHOD_PAYROLL, DISBURSEMENT_METHOD_OUTSIDE];

// Origen de la deuda: solo el desembolso de dinero implica una entrega efectiva.
export const DEBT_ORIGIN_DISBURSEMENT = "Desembolso de dinero";
export const DEBT_ORIGIN_PURCHASE = "Compra de bien o servicio";
export const DEBT_ORIGINS = [DEBT_ORIGIN_DISBURSEMENT, DEBT_ORIGIN_PURCHASE];

// Medios por los que se entrega el dinero. Sin valor por defecto: caja chica no
// es una modalidad habitual en PAMA.
export const DISBURSEMENT_MEDIUMS = ["Transferencia", "Depósito", "Cheque", "Efectivo / Caja chica"];
export const CASH_MEDIUM = "Efectivo / Caja chica";

// Deuda por compra de bien o servicio: no salió dinero de PAMA ni se entregó
// efectivo al trabajador, así que no corresponde registrar desembolso.
export const isDebtWithoutDelivery = (loan) =>
  Boolean(loan) && loan.debt_origin === DEBT_ORIGIN_PURCHASE;

// Registro anterior que solo tiene la modalidad histórica (sin medio).
export const isLegacyDisbursement = (loan) =>
  Boolean(loan && loan.disbursement_method && !loan.disbursement_medium);

// Un préstamo tiene datos de desembolso cuando se registraron fecha efectiva y
// medio (o, en registros históricos, la modalidad). Las deudas sin entrega de
// dinero no tienen desembolso. Los préstamos históricos incompletos se dejan
// vacíos a propósito: no se completan solos.
export const hasDisbursementData = (loan) => {
  if (!loan || isDebtWithoutDelivery(loan)) return false;
  return Boolean(loan.disbursement_date && (loan.disbursement_medium || loan.disbursement_method));
};

// Entrega de dinero todavía sin registrar (distinta de "no aplica").
export const hasPendingDisbursement = (loan) =>
  Boolean(loan) && !isDebtWithoutDelivery(loan) && !hasDisbursementData(loan);

// Medio y entidad en una sola línea para la boleta y las tarjetas.
export const disbursementMeansLabel = (item) => {
  if (!item) return "";
  const means = item.medium || item.method || "";
  return [means, item.entity || ""].filter(Boolean).join(" · ");
};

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

// Copia del capital guardada en la boleta (calculation_summary.loan_disbursement).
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
      medium: "",
      entity: "",
      reference: "",
      concept_code: "",
      concept_name: "PRÉSTAMO",
      includes_in_payment: true,
      included_in_net: false,
      confirmed: false,
    }];
  }
  return [];
};

const sumItems = (items = []) =>
  roundMoney(items.reduce((sum, item) => sum + Math.abs(safePayrollNumber(item.amount)), 0));

// Capital total registrado en la boleta.
export const payslipCapitalAmount = (payslip) => sumItems(payslipDisbursementItems(payslip));

// Boletas nuevas: el capital ya está dentro de net_pay. Las antiguas lo sumaban
// aparte, así que se conserva su lectura histórica.
export const capitalIncludedInNet = (payslip) =>
  payslip?.calculation_summary?.loan_disbursement?.included_in_net === true;

// Capital que la boleta antigua sumaba al importe a entregar (solo histórico).
export const payslipDisbursementAmount = (payslip) =>
  sumItems(payslipDisbursementItems(payslip).filter(i => i.includes_in_payment));

// Capital ya entregado e imputado a esta boleta.
export const payslipPaidAmount = (payslip) => {
  if (!capitalIncludedInNet(payslip)) return 0;
  return roundMoney(safePayrollNumber(payslip?.disbursement_paid_amount));
};

// Importe que corresponde entregar por esta boleta: el neto documental. En boletas
// antiguas se conserva la fórmula anterior (neto + capital por planilla).
export const payslipTotalToDeliver = (payslip) =>
  roundMoney(
    safePayrollNumber(payslip?.net_pay) +
    (capitalIncludedInNet(payslip) ? 0 : payslipDisbursementAmount(payslip))
  );

// Saldo pendiente de abono: lo que todavía falta entregar.
export const payslipPendingBalance = (payslip) =>
  roundMoney(payslipTotalToDeliver(payslip) - payslipPaidAmount(payslip));

export const buildDisbursementEntry = (loan, concept) => {
  const amount = roundMoney(safePayrollNumber(loan?.amount));
  const legacy = isLegacyDisbursement(loan);
  return {
    loan_id: loan?.id || "",
    loan_amount: amount,
    amount,
    date: loan?.disbursement_date || "",
    // La modalidad histórica se conserva solo en registros anteriores; los nuevos
    // identifican el medio y la entidad por los que salió el dinero.
    method: legacy ? loan.disbursement_method : "",
    medium: loan?.disbursement_medium || "",
    entity: loan?.disbursement_entity || "",
    reference: loan?.disbursement_reference || "",
    // Copia de identificación del concepto utilizado (no se relee del catálogo).
    concept_id: concept?.id || "",
    concept_code: concept?.concept_code || "",
    concept_name: concept?.concept_name || "",
    includes_in_payment: true,
    included_in_net: true,
    confirmed: Boolean(loan?.disbursement_confirmed),
  };
};

// Etiqueta del estado de entrega, compartida por la vista previa, la impresión,
// el PDF y el Excel.
export const disbursementEffectLabel = (item) => {
  if (item?.included_in_net === false || item?.includes_in_payment === false) {
    return "Informativo: no integra el neto";
  }
  if (item?.confirmed) return "Entrega registrada — ya entregada";
  return "Incluido en el neto — pendiente de entrega";
};

// Resumen que se guarda en la boleta: préstamo, concepto, fecha, medio y monto.
export const buildDisbursementSummary = (items = [], { includedInNet = false, paidAmount = 0 } = {}) => {
  if (!Array.isArray(items) || items.length === 0) return null;
  const methods = [...new Set(items.map(i => i.method).filter(Boolean))];
  return {
    date: items[0].date || "",
    method: methods.length === 1 ? methods[0] : "",
    amount: sumItems(items),
    paid_amount: roundMoney(paidAmount),
    included_in_net: includedInNet,
    includes_in_payment: includedInNet,
    informative_amount: includedInNet ? 0 : sumItems(items),
    items,
  };
};

// Entregas que corresponden al período calculado y todavía no están incorporadas en
// otra boleta. Devuelve { byEmployee: { [employee_id]: [entrega] }, issues: [] }.
// Cada entrega lleva el concepto de ingreso resuelto contra el catálogo; si falta
// la asociación, se informa y no se incorpora nada (no se inventa un código).
export const buildDisbursementsByEmployee = ({
  loans = [],
  payslips = [],
  month,
  year,
  payrollType,
  catalog = [],
}) => {
  const byEmployee = {};
  const issues = [];
  (loans || []).forEach(loan => {
    if (!loan || loan.is_deleted || !hasDisbursementData(loan)) return;
    const period = disbursementPeriod(loan.disbursement_date);
    if (!period || period.month !== month || period.year !== year) return;

    const ctx = { month, year, payrollType, employeeId: loan.employee_id };

    // Ya incorporado en una boleta vigente: no repetirlo. Si esa boleta ya no
    // existe (asociación huérfana) la comprobación no bloquea, para que el capital
    // se siga informando en la boleta del período del desembolso.
    if (loan.disbursement_payslip_id) {
      const owner = (payslips || []).find(p => p.id === loan.disbursement_payslip_id);
      if (owner && (!isReplaceable(owner) || !samePayroll(owner, ctx))) return;
    }

    // Respaldo: si otra boleta ya contiene este capital, no repetirlo.
    const alreadyInOtherPayslip = (payslips || []).some(p => {
      if (samePayroll(p, ctx) && isReplaceable(p)) return false;
      return payslipDisbursementItems(p).some(i => i.loan_id === loan.id);
    });
    if (alreadyInOtherPayslip) return;

    const { concept, error } = resolveConceptForFunction(catalog, loan.disbursement_concept_id, "prestamo_entrega");
    if (error) {
      issues.push({
        loan_id: loan.id,
        employee_id: loan.employee_id,
        amount: roundMoney(safePayrollNumber(loan.amount)),
        message: error,
      });
      return;
    }

    if (!byEmployee[loan.employee_id]) byEmployee[loan.employee_id] = [];
    byEmployee[loan.employee_id].push(buildDisbursementEntry(loan, concept));
  });
  return { byEmployee, issues };
};

// Asocia el capital a la boleta que lo incorpora. Es un reclamo verificado: se
// escribe solo si el préstamo no tiene boleta responsable y se confirma quién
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

// Asocia las entregas de las boletas recién creadas. Si otra boleta se hizo
// responsable de alguna, se retira de esta para no incorporar el capital dos veces
// (también del neto y del total de ingresos).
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

    const removed = roundMoney(sumItems(items) - sumItems(claimed));
    const summary = payslip.calculation_summary || {};
    const paidAmount = roundMoney(
      claimed.filter(i => i.confirmed).reduce((sum, i) => sum + Math.abs(safePayrollNumber(i.amount)), 0)
    );
    const nextNet = roundMoney(safePayrollNumber(payslip.net_pay) - removed);
    await base44.entities.Payslip.update(payslip.id, {
      loan_disbursement: sumItems(claimed),
      total_income: roundMoney(safePayrollNumber(payslip.total_income) - removed),
      net_pay: nextNet,
      disbursement_paid_amount: paidAmount,
      pending_payment_amount: roundMoney(nextNet - paidAmount),
      calculation_summary: {
        ...summary,
        loan_disbursement: buildDisbursementSummary(claimed, { includedInNet: true, paidAmount }),
      },
    });
  }
};

// Libera la asociación de las boletas indicadas para que el capital pueda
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
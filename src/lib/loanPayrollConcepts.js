// Conceptos de descuento por deudas del trabajador (préstamos y compras).
//
// Se separan por origen de la deuda:
//   - Cuotas de un préstamo con entrega de dinero: concepto "Cuota de Préstamo"
//     con el código 0706 (descuento por préstamos).
//   - Cuotas de una deuda por compra de bien o servicio: concepto propio, sin
//     código confirmado, para no asimilarlas al préstamo ni generar un ingreso
//     por entrega de dinero.
//
// El descuento de la cuota es independiente del desembolso: registrar la deuda o
// el cronograma no genera ningún ingreso.

import { roundMoney } from "@/lib/payrollUtils";
import { LOAN_CONCEPT_CODE, LOAN_CONCEPT_NAME, PURCHASE_DEBT_CONCEPT_NAME } from "@/lib/loanPayroll";
import { DEBT_ORIGIN_PURCHASE } from "@/lib/loanDisbursement";

/**
 * Arma los conceptos de descuento del empleado para las cuotas del período.
 * @param {Object} params
 * @param {string} params.employeeId
 * @param {Array} params.installments cuotas pendientes del período (con debt_origin)
 * @param {boolean} params.hasConfiguredLoanConcept si el usuario ya configuró un
 *   concepto de préstamo; en ese caso se respeta y se le entregan todas las cuotas.
 * @returns {{ concepts: Array, installmentsForCalc: Array }}
 */
export const buildLoanConceptsForEmployee = ({ employeeId, installments = [], hasConfiguredLoanConcept = false }) => {
  const all = installments || [];
  if (all.length === 0) return { concepts: [], installmentsForCalc: all };
  // Concepto configurado por el usuario: ya suma todas las cuotas, no se duplica.
  if (hasConfiguredLoanConcept) return { concepts: [], installmentsForCalc: all };

  const moneyInstallments = all.filter(i => i.debt_origin !== DEBT_ORIGIN_PURCHASE);
  const purchaseInstallments = all.filter(i => i.debt_origin === DEBT_ORIGIN_PURCHASE);
  const concepts = [];

  if (moneyInstallments.length > 0) {
    concepts.push({
      employee_id: employeeId,
      concept_type: "Descuento",
      concept_category: "Préstamos",
      concept_name: LOAN_CONCEPT_NAME,
      // Código 0706 conservado como texto para mantener el cero inicial.
      concept_code: LOAN_CONCEPT_CODE,
      system_logic_type: "loan_installment",
      is_dynamic: true,
      is_recurring: true,
      applies_to_payroll_types: ["Mensual"],
    });
  }

  if (purchaseInstallments.length > 0) {
    concepts.push({
      employee_id: employeeId,
      concept_type: "Descuento",
      concept_category: "Préstamos",
      concept_name: PURCHASE_DEBT_CONCEPT_NAME,
      concept_code: "",
      is_dynamic: false,
      amount: roundMoney(purchaseInstallments.reduce((sum, i) => sum + (parseFloat(i.amount) || 0), 0)),
      is_recurring: true,
      applies_to_payroll_types: ["Mensual"],
    });
  }

  // El concepto de préstamo consume solo las cuotas con entrega de dinero.
  return { concepts, installmentsForCalc: moneyInstallments };
};
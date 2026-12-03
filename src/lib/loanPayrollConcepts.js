// Conceptos de préstamo y de deudas sin entrega de dinero.
//
// El código y la descripción NO están escritos en el sistema: se resuelven contra
// el catálogo de conceptos (PayrollConcept) mediante la asociación configurada en
// el préstamo o heredada de su tipo. Si falta la asociación se informa el motivo y
// no se genera ningún concepto: nunca se inventa un código ni se clasifica en
// silencio.
//
//   - Cuotas de un préstamo con entrega de dinero: concepto de DESCUENTO asociado
//     (installment_concept_id).
//   - Cuotas de una deuda por compra de bien o servicio: concepto de DESCUENTO
//     asociado (purchase_concept_id), que puede coincidir con el de dinero,
//     sin ingreso ni desembolso.
//   - Entrega del capital: concepto de INGRESO asociado (disbursement_concept_id),
//     que se incorpora como una línea de ingresos de la boleta del período.

import { roundMoney } from "@/lib/payrollUtils";
import { DEBT_ORIGIN_PURCHASE } from "@/lib/loanDisbursement";
import { resolveConceptForFunction } from "@/lib/payrollConceptCatalog";

const groupBy = (list, keyFn) => {
  const groups = new Map();
  (list || []).forEach(item => {
    const key = keyFn(item) || "";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  });
  return groups;
};

const conceptBase = (employeeId, concept) => ({
  employee_id: employeeId,
  concept_code: concept.concept_code || "",
  concept_name: concept.concept_name,
  concept_id: concept.id,
});

/**
 * Arma los conceptos de descuento del empleado para las cuotas del período.
 * @param {Object} params
 * @param {string} params.employeeId
 * @param {Array} params.installments cuotas pendientes del período (con debt_origin
 *   y los ids de concepto asociados)
 * @param {Array} params.catalog catálogo completo de conceptos (PayrollConcept)
 * @param {boolean} params.hasConfiguredLoanConcept si el usuario ya configuró un
 *   concepto de préstamo con lógica del sistema; en ese caso se respeta y no se
 *   duplica el descuento de las cuotas de préstamo.
 * @returns {{ concepts: Array, installmentsForCalc: Array, issues: string[] }}
 */
export const buildLoanConceptsForEmployee = ({
  employeeId,
  installments = [],
  catalog = [],
  hasConfiguredLoanConcept = false,
}) => {
  const all = installments || [];
  if (all.length === 0) return { concepts: [], installmentsForCalc: all, issues: [] };

  const moneyInstallments = all.filter(i => i.debt_origin !== DEBT_ORIGIN_PURCHASE);
  const purchaseInstallments = all.filter(i => i.debt_origin === DEBT_ORIGIN_PURCHASE);
  const concepts = [];
  const issues = [];

  // Cuotas de préstamo con entrega de dinero.
  if (!hasConfiguredLoanConcept) {
    groupBy(moneyInstallments, i => i.installment_concept_id).forEach((group, conceptId) => {
      const { concept, error } = resolveConceptForFunction(catalog, conceptId, "prestamo_cuota");
      if (error) {
        issues.push(`${error} (${group.length} cuota(s) de préstamo sin descontar)`);
        return;
      }
      concepts.push({
        ...conceptBase(employeeId, concept),
        concept_type: "Descuento",
        concept_category: "Préstamos",
        concept_function: "prestamo_cuota",
        system_logic_type: "loan_installment",
        is_dynamic: true,
        is_recurring: true,
        applies_to_payroll_types: ["Mensual"],
        // Cada concepto consume únicamente sus propias cuotas.
        loan_installments: group,
      });
    });
  }

  // Cuotas de deudas sin entrega de dinero: concepto propio, sin ingreso asociado.
  groupBy(purchaseInstallments, i => i.purchase_concept_id).forEach((group, conceptId) => {
    const { concept, error } = resolveConceptForFunction(catalog, conceptId, "compra_cuota");
    if (error) {
      issues.push(`${error} (${group.length} cuota(s) por compra sin descontar)`);
      return;
    }
    concepts.push({
      ...conceptBase(employeeId, concept),
      concept_type: "Descuento",
      concept_category: "Préstamos",
      concept_function: "compra_cuota",
      is_dynamic: false,
      amount: roundMoney(group.reduce((sum, i) => sum + (parseFloat(i.amount) || 0), 0)),
      is_recurring: true,
      applies_to_payroll_types: ["Mensual"],
    });
  });

  // El concepto de cuota de préstamo consume solo las cuotas con entrega de dinero.
  return { concepts, installmentsForCalc: moneyInstallments, issues };
};

/**
 * Convierte las entregas de capital del período en conceptos de INGRESO de la
 * boleta, con el código y la descripción del concepto asociado. El importe no se
 * prorratea ni se modifica: es el capital entregado.
 */
export const buildCapitalIncomeConcepts = ({ employeeId, entries = [], payrollType = "Mensual" }) => {
  return (entries || [])
    .filter(entry => entry && entry.concept_id && roundMoney(entry.amount) > 0)
    .map(entry => ({
      employee_id: employeeId,
      concept_type: "Ingreso",
      concept_category: "Otros",
      concept_function: "prestamo_entrega",
      // El capital no es remuneración: no integra base previsional, ESSALUD ni renta.
      affects_pension_base: false,
      concept_code: entry.concept_code || "",
      concept_name: entry.concept_name || "Entrega de préstamo",
      concept_id: entry.concept_id,
      is_dynamic: false,
      amount: roundMoney(entry.amount),
      is_recurring: false,
      applies_to_payroll_types: [payrollType, "Mensual", "Adicional", "SNP"],
    }));
};
// Integración de préstamos con la planilla mensual.
//
//   - MAX_LOAN_INSTALLMENTS: plazo máximo de cuotas de un préstamo (12 meses).
//   - buildInstallmentsByEmployee: agrupa las cuotas pendientes del período por
//     empleado, considerando únicamente préstamos activos.
//   - sumLoanDeduction: total descontado por cuotas de préstamo en una boleta.
// Los estados de cuotas se sincronizan en la transacción del backend local.

import { safePayrollNumber, roundMoney } from "@/lib/payrollUtils";

export const MAX_LOAN_INSTALLMENTS = 12;

export const LOAN_CONCEPT_NAME = "Cuota de Préstamo";
export const LOAN_CONCEPT_CATEGORY = "Préstamos";
// Código del descuento por préstamos (PLAME, según RRHH). Se conserva como texto
// para mantener el cero inicial.
export const LOAN_CONCEPT_CODE = "0706";
// Código del ingreso asociado a la entrega del préstamo (PLAME, según RRHH). Es
// independiente del descuento de la cuota y se usa solo para identificar el
// capital entregado en la boleta.
export const LOAN_DISBURSEMENT_CODE = "1006";
// Nombre histórico para boletas sin snapshot. Las nuevas compras usan el concepto
// asociado del catálogo, que puede ser el mismo que el de las cuotas de dinero.
export const PURCHASE_DEBT_CONCEPT_NAME = "Descuento por compra de bienes";

// Cuotas pendientes del período agrupadas por empleado (solo préstamos activos).
export const buildInstallmentsByEmployee = (installments = [], activeLoans = [], payrollType = "Mensual") => {
  if (payrollType !== "Mensual") return {};
  const loansById = new Map((activeLoans || []).map(l => [l.id, l]));
  const byEmployee = {};
  (installments || []).forEach(inst => {
    const loan = loansById.get(inst.loan_id);
    if (!loan || loan.is_deleted || !["Activo", "Pagado"].includes(loan.status)) return;
    if (!["Pendiente", "Aplicado"].includes(inst.status)) return;
    if (!byEmployee[loan.employee_id]) byEmployee[loan.employee_id] = [];
    // El origen acompaña a la cuota para separar el descuento de préstamo del de
    // una deuda por compra de bien o servicio. Los conceptos asociados viajan con
    // la cuota para resolverlos contra el catálogo (nunca por código escrito).
    byEmployee[loan.employee_id].push({
      ...inst,
      debt_origin: loan.debt_origin || "",
      installment_concept_id: loan.installment_concept_id || "",
      purchase_concept_id: loan.purchase_concept_id || "",
    });
  });
  return byEmployee;
};

// Total descontado por cuotas de préstamo dentro de los descuentos calculados.
export const sumLoanDeduction = (deductions = []) =>
  roundMoney(
    (deductions || [])
      .filter(d =>
        d.system_logic_type === "loan_installment" ||
        String(d.calculation_formula || "").trim().toLowerCase() === "loan_installment" ||
        d.concept_category === LOAN_CONCEPT_CATEGORY
      )
      .reduce((sum, d) => sum + Math.abs(safePayrollNumber(d.calculated_amount)), 0)
  );

// Venta de vacaciones y adelanto de gratificación en planilla.
//
// Ambos son INGRESOS de la boleta del período en que se pagan, no descuentos:
//   - Venta de vacaciones: se paga en el mes/año indicado en el propio registro
//     (payment_period_month / payment_period_year) y con su tipo de planilla.
//   - Adelanto de gratificación: se paga en su mes de pago
//     (payment_period_month / payment_period_year), que es independiente del
//     período de gratificación de destino (gratification_period / _year). El
//     descuento del saldo contra la gratificación conserva su comportamiento
//     actual (apply_to_gratification) y no se toca desde aquí.
//
// El importe se incorpora con el concepto GENERAL del catálogo cuya función es
// venta_vacaciones o adelanto_gratificacion. No se crea un concepto por
// empleado: basta con registrar la venta o el adelanto.
//
// Un mismo registro se incorpora en una sola boleta: la asociación
// applied_to_payslip_id lo garantiza, incluso al regenerar la planilla.

import { base44 } from "@/api/base44Client";
import { safePayrollNumber, roundMoney } from "@/lib/payrollUtils";
import {
  CONCEPT_FUNCTIONS,
  conceptDescription,
  conceptFunctionOf,
  normalizeConceptCode,
} from "@/lib/payrollConceptCatalog";

export const VENTA_VACACIONES_FUNCTION = "venta_vacaciones";
export const ADELANTO_GRATIFICACION_FUNCTION = "adelanto_gratificacion";

export const SOURCE_VENTA_VACACIONES = "venta_vacaciones";
export const SOURCE_ADELANTO_GRATIFICACION = "adelanto_gratificacion";

// Estados que ya representan un registro registrado o aprobado por RR. HH.
// Rechazado y Revertido quedan fuera: no se pagan.
export const VENTA_ELIGIBLE_STATUSES = ["Pendiente", "Aprobada", "Aplicada", "Pagada"];
export const ADELANTO_ELIGIBLE_STATUSES = ["Pendiente", "Aprobado", "Aplicado", "Pagado"];

// Definición de los dos conceptos generales. Los códigos 1001 y 1002 pertenecen
// al rango de definición libre del empleador (1001–1020), por lo que no chocan
// con los códigos PLAME estándar. Se conservan como datos copiables.
export const SUGGESTED_CONCEPTS = [
  {
    employee_id: "general",
    concept_type: "Ingreso",
    concept_category: "Otros",
    concept_code: "1001",
    concept_name: "VENTA DE VACACIONES",
    description:
      "Importe de la venta de días de vacaciones, pagado en la planilla del período indicado en el registro de venta.",
    concept_function: VENTA_VACACIONES_FUNCTION,
    is_active: true,
    is_recurring: true,
    is_dynamic: false,
    amount: 0,
    applies_to_payroll_types: ["Mensual", "Adicional", "SNP"],
  },
  {
    employee_id: "general",
    concept_type: "Ingreso",
    concept_category: "Otros",
    concept_code: "1002",
    concept_name: "ADELANTO DE GRATIFICACIÓN",
    description:
      "Importe del adelanto de gratificación, pagado en la planilla del mes de pago indicado en el registro del adelanto.",
    concept_function: ADELANTO_GRATIFICACION_FUNCTION,
    is_active: true,
    is_recurring: true,
    is_dynamic: false,
    amount: 0,
    applies_to_payroll_types: ["Mensual", "Adicional", "SNP"],
  },
];

// Un concepto general de estos dos tipos no se aplica como monto fijo: su importe
// sale del registro de venta o de adelanto. Se excluye del listado normal.
export const isAutoSourcedConcept = (concept) => {
  const fn = conceptFunctionOf(concept);
  return fn === VENTA_VACACIONES_FUNCTION || fn === ADELANTO_GRATIFICACION_FUNCTION;
};

export const findAutoSourceConcept = (catalog = [], fn = "") =>
  (catalog || []).find(
    (concept) => concept?.employee_id === "general" && conceptFunctionOf(concept) === fn
  ) || null;

const resolveGeneralConcept = (catalog, fn) => {
  const meta = CONCEPT_FUNCTIONS[fn];
  const found = findAutoSourceConcept(catalog, fn);
  if (!found) {
    return {
      concept: null,
      error: `Falta el concepto general de ${meta.label.toLowerCase()}. Créalo en Conceptos de Planilla con la función «${meta.label}».`,
    };
  }
  if (found.is_active === false) {
    return {
      concept: null,
      error: `El concepto general «${conceptDescription(found)}» está deshabilitado: habilítalo para incorporar estos importes.`,
    };
  }
  if (found.concept_type !== "Ingreso") {
    return {
      concept: null,
      error: `El concepto general «${conceptDescription(found)}» debe ser de tipo Ingreso.`,
    };
  }
  return { concept: found, error: "" };
};

const samePayroll = (payslip, ctx) =>
  Boolean(payslip) &&
  payslip.month === ctx.month &&
  payslip.year === ctx.year &&
  payslip.payroll_type === ctx.payrollType &&
  payslip.employee_id === ctx.employeeId;

// La boleta del mismo empleado, período y tipo se reemplaza al regenerar la
// planilla, así que no bloquea. Una boleta de otro período sí bloquea: el registro
// ya se pagó y no debe pagarse dos veces.
const ownerBlocks = (record, payslips, ctx) => {
  if (!record?.applied_to_payslip_id) return false;
  const owner = (payslips || []).find((p) => p.id === record.applied_to_payslip_id);
  if (!owner) return false;
  return !samePayroll(owner, ctx);
};

const periodMatches = (record, month, year) =>
  Number(record?.payment_period_month) === Number(month) &&
  Number(record?.payment_period_year) === Number(year);

const buildEntry = (record, type, concept) => ({
  source_type: type,
  source_id: record.id,
  employee_id: record.employee_id,
  amount: roundMoney(safePayrollNumber(record.amount)),
  concept_id: concept.id,
  concept_code: normalizeConceptCode(concept.concept_code),
  concept_name: conceptDescription(concept),
  detail:
    type === SOURCE_VENTA_VACACIONES
      ? `Venta de ${Number(record.days_sold) || 0} día(s) de vacaciones`
      : `Adelanto para gratificación ${record.gratification_period || ""} ${record.gratification_year || ""}`.trim(),
});

/**
 * Registros del período que corresponden a la planilla calculada, agrupados por
 * empleado. Devuelve { byEmployee, issues }: si falta el concepto general o está
 * deshabilitado, se informa y no se incorpora nada (no se inventa un código).
 */
export const buildAutoSourcesByEmployee = ({
  ventas = [],
  adelantos = [],
  payslips = [],
  month,
  year,
  payrollType,
  catalog = [],
}) => {
  const byEmployee = {};
  const issues = [];

  // La planilla quincenal es solo el adelanto de sueldo.
  if (payrollType === "Quincenal") return { byEmployee, issues };

  const push = (record, type) => {
    const ctx = { month, year, payrollType, employeeId: record.employee_id };
    if (ownerBlocks(record, payslips, ctx)) return;

    const fn =
      type === SOURCE_VENTA_VACACIONES ? VENTA_VACACIONES_FUNCTION : ADELANTO_GRATIFICACION_FUNCTION;
    const { concept, error } = resolveGeneralConcept(catalog, fn);
    const amount = roundMoney(safePayrollNumber(record.amount));
    if (error) {
      issues.push({ employee_id: record.employee_id, amount, message: error });
      return;
    }
    if (amount <= 0) return;

    if (!byEmployee[record.employee_id]) byEmployee[record.employee_id] = [];
    byEmployee[record.employee_id].push(buildEntry(record, type, concept));
  };

  (ventas || []).forEach((sale) => {
    if (!sale || !VENTA_ELIGIBLE_STATUSES.includes(sale.status)) return;
    if (String(sale.payroll_type || "Mensual") !== payrollType) return;
    if (!periodMatches(sale, month, year)) return;
    push(sale, SOURCE_VENTA_VACACIONES);
  });

  (adelantos || []).forEach((advance) => {
    if (!advance || !ADELANTO_ELIGIBLE_STATUSES.includes(advance.status)) return;
    if (String(advance.payment_payroll_type || "Mensual") !== payrollType) return;
    if (!periodMatches(advance, month, year)) return;
    push(advance, SOURCE_ADELANTO_GRATIFICACION);
  });

  return { byEmployee, issues };
};

/**
 * Convierte los registros del período en líneas de INGRESO de la boleta, con el
 * código y la descripción del concepto general. El importe no se prorratea: es
 * el importe registrado.
 */
export const buildAutoSourceIncomeConcepts = ({ employeeId, entries = [], payrollType = "Mensual" }) =>
  (entries || [])
    .filter((entry) => entry && entry.concept_id && roundMoney(entry.amount) > 0)
    .map((entry) => ({
      employee_id: employeeId,
      concept_type: "Ingreso",
      concept_category: "Otros",
      concept_function: entry.source_type,
      concept_code: entry.concept_code || "",
      concept_name: entry.concept_name || "",
      concept_id: entry.concept_id,
      is_dynamic: false,
      amount: roundMoney(entry.amount),
      is_recurring: false,
      applies_to_payroll_types: [payrollType],
      // El adelanto de gratificación no integra la base de aportes previsionales.
      // La venta de vacaciones es remunerativa y conserva su afectación.
      ...(entry.source_type === SOURCE_ADELANTO_GRATIFICACION ? { affects_pension_base: false } : {}),
    }));

// Copia de los registros incorporados que se guarda en la boleta
// (calculation_summary.vacation_advance): vista previa, boleta, reportes y
// exportaciones leen de aquí, sin recalcular.
export const buildAutoSourceSummary = (entries = []) => ({
  count: entries.length,
  total: roundMoney(entries.reduce((sum, entry) => sum + safePayrollNumber(entry.amount), 0)),
  items: entries.map((entry) => ({
    source_type: entry.source_type,
    source_id: entry.source_id,
    amount: entry.amount,
    concept_code: entry.concept_code,
    concept_name: entry.concept_name,
    detail: entry.detail,
  })),
});

/**
 * Asocia cada registro con la boleta que lo incorporó. Solo escribe la
 * asociación: no cambia el estado ni los saldos de gratificación, para no
 * sobrescribir lo que RR. HH. haya definido manualmente.
 */
export const settleAutoSourceLinks = async (payslips = []) => {
  for (const payslip of payslips || []) {
    const items = payslip?.calculation_summary?.vacation_advance?.items || [];
    for (const item of items) {
      if (!payslip.id || !item?.source_id) continue;
      try {
        if (item.source_type === SOURCE_VENTA_VACACIONES) {
          await base44.entities.VentaVacaciones.update(item.source_id, {
            applied_to_payslip_id: payslip.id,
            applied_date: new Date().toISOString(),
          });
        } else {
          await base44.entities.AdelantoGratificacion.update(item.source_id, {
            applied_to_payslip_id: payslip.id,
          });
        }
      } catch (error) {
        // La asociación es control de duplicados: si falla, la boleta ya está
        // emitida y no debe perderse por este paso auxiliar.
        console.warn("[Planilla] No se pudo asociar el registro de origen a la boleta:", error);
      }
    }
  }
};

/**
 * Libera la asociación de las boletas indicadas (reemplazo o eliminación) para
 * que el registro pueda incorporarse a la nueva boleta. Solo boletas "Calculada":
 * una aprobada o pagada es histórica y conserva su asociación.
 */
export const releaseAutoSourceLinks = async (entries = []) => {
  const ids = [];
  for (const entry of entries || []) {
    if (!entry) continue;
    const payslip = typeof entry === "string" ? await base44.entities.Payslip.get(entry) : entry;
    if (payslip?.id && payslip.status === "Calculada") ids.push(payslip.id);
  }
  if (ids.length === 0) return 0;

  try {
    const [ventas, adelantos] = await Promise.all([
      base44.entities.VentaVacaciones.filter({ applied_to_payslip_id: { $in: ids } }),
      base44.entities.AdelantoGratificacion.filter({ applied_to_payslip_id: { $in: ids } }),
    ]);
    if (ventas.length > 0) {
      await base44.entities.VentaVacaciones.bulkUpdate(
        ventas.map((v) => ({ id: v.id, applied_to_payslip_id: "" }))
      );
    }
    if (adelantos.length > 0) {
      await base44.entities.AdelantoGratificacion.bulkUpdate(
        adelantos.map((a) => ({ id: a.id, applied_to_payslip_id: "" }))
      );
    }
    return ventas.length + adelantos.length;
  } catch (error) {
    console.warn("[Planilla] No se pudo liberar la asociación de los registros de origen:", error);
    return 0;
  }
};
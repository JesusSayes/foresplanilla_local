/**
 * Módulo de cálculo automático de conceptos de planilla
 * Evalúa fórmulas dinámicas, aplica lógica del sistema y maneja montos fijos
 */

import { getFamilyAllowanceEligibility } from "@/lib/familyAllowance";
import {
  isLegacyAutoPensionConcept,
  classifyPensionConcepts,
  getPensionAffiliationIssues,
  isMixtaCommission,
  pensionConceptKey,
} from "@/lib/pensionConcepts";
import { computePrevisionalVariables } from "@/lib/previsionalBase";
import { isAfpInsuranceExemptByAge } from "@/lib/afpInsuranceAge";
import { isEssaludContribution, essaludBase } from "@/lib/essaludContribution";
import { movilidadRemunerableDays } from "@/lib/movilidadDays";

// Catálogo de lógicas del sistema disponibles
export const SYSTEM_LOGIC_TYPES = {
  family_allowance: {
    label: "Asignación Familiar",
    description: "Calcula automáticamente según derechohabientes (10% RMV si tiene hijos elegibles)",
    concept_type: "Ingreso",
    concept_category: "Asignaciones",
  },
  tardiness_discount: {
    label: "Descuento por Tardanzas",
    description: "Calcula descuento según minutos de tardanza (reglamento interno)",
    concept_type: "Descuento",
    concept_category: "Descuentos Varios",
  },
  early_departure_discount: {
    label: "Descuento por Salida Anticipada",
    description: "Calcula descuento según minutos de salida anticipada (sin tolerancia, desde el primer minuto)",
    concept_type: "Descuento",
    concept_category: "Descuentos Varios",
  },
  absence_discount: {
    label: "Descuento por Inasistencias",
    description: "Calcula descuento proporcional por días de inasistencia",
    concept_type: "Descuento",
    concept_category: "Descuentos Varios",
  },
  salary_advance: {
    label: "Adelanto Quincenal",
    description: "Monto del adelanto de sueldo quincenal según configuración",
    concept_type: "Descuento",
    concept_category: "Descuentos Varios",
  },
  loan_installment: {
    label: "Cuota de Préstamo",
    description: "Cuota mensual de préstamo según tabla de amortización",
    concept_type: "Descuento",
    concept_category: "Préstamos",
  },
  pension_contribution: {
    label: "Aporte AFP/ONP",
    description: "Calcula automáticamente el descuento al sistema de pensiones (AFP u ONP) según la configuración del empleado",
    concept_type: "Descuento",
    concept_category: "AFP/ONP",
  },
};

export class PayrollCalculator {
  constructor(employee, month, year, payrollType = "Mensual", quincenalPct = 0.40) {
    this.employee = employee;
    this.month = month;
    this.year = year;
    this.payrollType = payrollType;
    // Porcentaje decimal a aplicar en planillas quincenales (ej: 0.40 = 40%)
    this.quincenalPct = quincenalPct;
    this.calculationLog = [];
    this.errors = [];
    // Validación pensionaria: motivos que impiden generar la boleta (afiliación
    // incompleta o conceptos AFP/ONP ambiguos) y conceptos pensionarios ignorados.
    this.pensionValidation = { blocked: false, issues: [], ignoredConcepts: [] };
  }

  /**
   * Evalúa una fórmula de cálculo con variables del empleado
   */
  evaluateFormula(formula, context) {
    try {
      // Variables disponibles en las fórmulas
      const variables = {
        base_salary: context.base_salary || 0,
        quincenal_amount: context.quincenal_amount || 0,
        worked_days: context.worked_days ?? 30,
        movilidad_days: context.movilidad_days ?? (context.worked_days ?? 30),
        regular_hours: context.regular_hours || 0,
        overtime_hours: context.overtime_hours || 0,
        rmv: context.rmv || 1130,
        horas_extras_25: context.horas_extras_25 || 0,
        horas_extras_35: context.horas_extras_35 || 0,
        horas_extras_100: context.horas_extras_100 || 0,
        horas_nocturnas: context.horas_nocturnas || 0,
        total_income: context.total_income || 0,
        total_deductions: context.total_deductions || 0,
        transport_cost: context.transport_cost || 0,
        food_cost: context.food_cost || 0,
        activity_cost: context.activity_cost || 0,
        // Base previsional y sus componentes (variables derivadas de los conceptos ejecutados)
        remuneracion_mensual: context.remuneracion_mensual || 0,
        remuneracion_vacacional: context.remuneracion_vacacional || 0,
        asignacion_familiar: context.asignacion_familiar || 0,
        horas_extras: context.horas_extras || 0,
        descuentos_asistencia: context.descuentos_asistencia || 0,
        remuneracion_afecta: context.remuneracion_afecta || 0,
      };

      // Movilidad: los días de descanso médico dentro de los primeros 20 del año no
      // reducen el importe; solo los días excedentes (subsidiados) lo hacen. La fórmula
      // de movilidad (la que usa el costo de movilidad) toma movilidad_days en lugar de
      // worked_days. Actividad y alimentación conservan worked_days sin cambios.
      const formulaText = String(formula || "");
      if (/\btransport_cost\b/.test(formulaText) && /\bworked_days\b/.test(formulaText)) {
        variables.worked_days = variables.movilidad_days;
      }

      // Reemplazar variables en la fórmula (con límites de palabra para evitar sustituciones parciales)
      let evaluatedFormula = formula;
      Object.keys(variables).forEach(key => {
        const regex = new RegExp('\\b' + key + '\\b', 'g');
        evaluatedFormula = evaluatedFormula.replace(regex, variables[key]);
      });

      // Evaluar la expresión matemática
      const result = this.safeEval(evaluatedFormula);
      
      this.logCalculation({
        formula: formula,
        evaluatedFormula: evaluatedFormula,
        result: result,
        variables: variables,
        status: 'success'
      });

      return result;
    } catch (error) {
      this.errors.push({
        formula: formula,
        error: error.message,
        context: context
      });
      
      this.logCalculation({
        formula: formula,
        error: error.message,
        status: 'error'
      });

      return 0;
    }
  }

  /**
   * Evaluación segura de expresiones matemáticas
   */
  safeEval(expression) {
    // Convertir la expresión a string y limpiar espacios extras
    const expr = String(expression).trim();

    // Permitir solo operaciones matemáticas básicas (números, operadores, paréntesis, punto decimal)
    const allowedChars = /^[0-9+\-*/.() ]+$/;
    
    if (!allowedChars.test(expr)) {
      throw new Error(`Fórmula contiene caracteres no permitidos tras reemplazar variables: "${expr}"`);
    }

    try {
      // Usar Function para evaluar de forma segura
      const result = Function('"use strict"; return (' + expr + ')')();
      if (typeof result !== 'number' || !Number.isFinite(result) || Math.abs(result) > 500_000) return 0;
      return result;
    } catch (error) {
      throw new Error('Error al evaluar la fórmula: ' + error.message);
    }
  }

  /**
   * Aplica la lógica del sistema según el tipo configurado en el concepto
   */
  applySystemLogic(concept, context) {
    const logicType = concept.system_logic_type;

    try {
      let result = 0;
      let detail = "";

      switch (logicType) {
        case "family_allowance": {
          // Asignación familiar: 10% RMV si tiene hijos elegibles (menores de 18 o estudiantes 18-24)
          const info = getFamilyAllowanceEligibility(
            context.derechohabientes || [],
            context.rmv || 1130
          );
          result = info.amount;
          detail = info.qualifies
            ? `Califica: ${info.eligibleCount} hijo(s) elegible(s)`
            : "No califica (sin hijos elegibles)";
          break;
        }

        case "tardiness_discount": {
          // Descuento por tardanzas: (salario_diario / 8) * minutos_tardanza / 60
          // Aplica para tardanzas mayores a 10 minutos (tolerancia).
          // Usa la tardanza efectiva: si el registro tiene compensación activa
          // (tardiness_compensation_status="Activa"), descuenta los minutos
          // compensados de la tardanza original. Si la funcionalidad está
          // deshabilitada, usa late_minutes original sin cambios.
          const lateRecords = context.late_records || [];
          const enableComp = context.enable_tardiness_compensation || false;
          const totalLateMinutes = lateRecords.reduce((sum, r) => {
            const compMin = enableComp && r.tardiness_compensation_status === "Activa"
              ? (r.tardiness_compensation_minutes || 0)
              : 0;
            return sum + Math.max(0, (r.late_minutes || 0) - compMin);
          }, 0);
          const dailySalary = (context.base_salary || 0) / 30;
          const hourlyRate = dailySalary / 8;
          result = -(hourlyRate * (totalLateMinutes / 60));
          detail = `${totalLateMinutes} min de tardanza en ${lateRecords.length} día(s)`;
          break;
        }

        case "early_departure_discount": {
          // Descuento por salida anticipada: (salario_diario / 8) * minutos_salida / 60
          // Sin tolerancia: descuento desde el primer minuto de salida anticipada.
          // Usa early_departure_minutes calculado por el motor de asistencia
          // (ya considera justificaciones aprobadas y turnos nocturnos).
          const earlyRecords = context.early_departure_records || [];
          const totalEarlyMinutes = earlyRecords.reduce((sum, r) => {
            return sum + (r.early_departure_minutes || 0);
          }, 0);
          const dailySalary = (context.base_salary || 0) / 30;
          const hourlyRate = dailySalary / 8;
          result = -(hourlyRate * (totalEarlyMinutes / 60));
          detail = `${totalEarlyMinutes} min de salida anticipada en ${earlyRecords.length} día(s)`;
          break;
        }

        case "absence_discount": {
          // Descuento por inasistencias: salario_diario * días_falta
          const absentRecords = context.absent_records || [];
          const dailySalary = (context.base_salary || 0) / 30;
          result = -(dailySalary * absentRecords.length);
          detail = `${absentRecords.length} día(s) de inasistencia`;
          break;
        }

        case "salary_advance": {
          // Adelanto quincenal: base_salary * porcentaje quincenal
          result = -(context.quincenal_amount || 0);
          detail = `Adelanto quincenal`;
          break;
        }

        case "loan_installment": {
          // Cuota de préstamo: suma de las cuotas pendientes del período.
          // Se devuelve en POSITIVO, igual que los demás descuentos que alimentan
          // los totales de la boleta (montos fijos y aportes AFP/ONP): el llamador
          // acumula la magnitud de los descuentos y luego la resta de los ingresos.
          // Un valor negativo aumentaría el neto a pagar en lugar de reducirlo.
          // Cada concepto de cuota consume únicamente sus propias cuotas (puede haber
          // más de un concepto de descuento configurado en el catálogo). Sin cuotas
          // propias se conserva el comportamiento anterior.
          const installments = concept.loan_installments || context.loan_installments || [];
          result = installments.reduce((sum, i) => sum + (parseFloat(i.amount) || 0), 0);
          detail = `${installments.length} cuota(s) de préstamo`;
          break;
        }

        default:
          detail = `Lógica del sistema no reconocida: "${logicType}"`;
          this.errors.push({ concept: concept.concept_name, error: detail });
      }

      this.logCalculation({
        concept: concept.concept_name,
        system_logic_type: logicType,
        result: result,
        detail: detail,
        status: 'success'
      });

      return result;
    } catch (error) {
      this.errors.push({
        concept: concept.concept_name,
        system_logic_type: logicType,
        error: error.message
      });

      this.logCalculation({
        concept: concept.concept_name,
        system_logic_type: logicType,
        error: error.message,
        status: 'error'
      });

      return 0;
    }
  }

  /**
   * ESSALUD (aportación del empleador).
   * base_essalud = máximo(remuneración básica del período, RMV del período).
   * El porcentaje no se fija en el código: se evalúa la fórmula configurada del
   * concepto reemplazando base_salary por esa base, de modo que el aporte cambia
   * solo si se cambia la fórmula en Conceptos de Planilla.
   */
  calculateEssaludContribution(concept, context, baseRemuneration, subsidizedDays = 0) {
    const base = essaludBase(baseRemuneration, context.rmv, { subsidizedDays, monthDays: new Date(this.year, this.month, 0).getDate() });
    const formula = String(concept.calculation_formula || "").trim();
    const rawAmount = formula
      ? this.evaluateFormula(formula, {
          ...context,
          base_salary: base,
          remuneracion_mensual: base,
          remuneracion_afecta: base,
        })
      : parseFloat(concept.amount) || 0;
    const amount = Math.round((Number(rawAmount) || 0) * 100) / 100;

    this.logCalculation({
      concept: concept.concept_name,
      system_logic_type: "essalud_contribution",
      result: amount,
      detail: `ESSALUD: base S/${base.toFixed(2)} (remuneración básica S/${(Number(baseRemuneration) || 0).toFixed(2)}, RMV del período S/${(Number(context.rmv) || 0).toFixed(2)})`,
      status: "success",
    });

    return {
      ...concept,
      calculated_amount: amount,
      calculation_method: formula ? "dynamic" : "fixed",
      applied_date: new Date().toISOString(),
    };
  }

  /**
   * Calcula el descuento automático al sistema de pensiones (AFP u ONP)
   * según la configuración del empleado y su AFP asignada.
   * @param {number} pensionBase - Remuneración afecta calculada a partir de ingresos
   *   y descuentos de asistencia ejecutados.
   * @param {Object} context - Contexto de cálculo (incluye afp)
   */
  calculatePensionContribution(pensionBase, context) {
    const employee = this.employee;
    const pensionSystem = employee.pension_system;

    if (!pensionSystem || pensionSystem === "Ninguno") {
      return { items: [], totalAmount: 0, name: "", code: "", detail: "Sin sistema de pensiones configurado" };
    }

    const base = Math.max(0, Number(pensionBase) || 0);

    // Devuelve { items: [{name, code, amount, detail}], totalAmount, name, code, detail }
    // Cada item se agrega como un descuento independiente en la boleta (según ley peruana:
    // aporte obligatorio, comisión y prima de seguro se muestran por separado).

    if (pensionSystem === "ONP") {
      // ONP: el subsidio por incapacidad temporal (0916) NO integra la base.
      const onpBase = Math.max(0, Number(context.onp_pension_base ?? pensionBase) || 0);
      const amount = onpBase * 0.13;
      const roundedOnp = Math.round(amount * 100) / 100;
      return {
        items: [{ name: "ONP", code: "0607", amount: roundedOnp, detail: `ONP 13% de S/${onpBase.toFixed(2)}` }],
        totalAmount: roundedOnp,
        name: "ONP",
        code: "0607",
        detail: `ONP 13% de S/${onpBase.toFixed(2)}`,
      };
    }

    if (pensionSystem === "AFP") {
      const afp = context.afp;
      if (!afp) {
        this.errors.push({ concept: "AFP", error: `Empleado ${employee.employee_code} tiene sistema AFP pero no tiene AFP asignada` });
        return { items: [], totalAmount: 0, name: "AFP", code: "", detail: "AFP no configurada para el empleado" };
      }
      // Fallback a 10% únicamente si el aporte obligatorio no está configurado.
      const obligatoryValue = Number(afp.obligatory_contribution_percentage ?? 10);
      const obligatory = Number.isFinite(obligatoryValue) ? obligatoryValue : 10;
      const rawInsurance = Number(afp.insurance_percentage) || 0;
      // Prima de seguro (0606): exenta desde el mes en que cumple 65 años.
      // El aporte obligatorio (0608) y la comisión (0601) no cambian.
      const insuranceExemptByAge = isAfpInsuranceExemptByAge(employee.birth_date, this.month, this.year);
      // Regla de RRHH: Mixta descuenta aporte y seguro, sin comisión mensual.
      // La comisión sobre el saldo no se retiene en la boleta.
      const commissionType = isMixtaCommission(employee) ? "Mixta" : "Flujo";
      const commission = commissionType === "Mixta"
        ? 0
        : (Number(afp.commission_percentage) || 0);
      const round2 = (v) => Math.round(v * 100) / 100;

      const items = [];
      // 1) Aporte obligatorio (sobre la base pensionaria)
      const aporteAmount = round2(base * (obligatory / 100));
      items.push({
        name: `Aporte Obligatorio AFP ${afp.name}`,
        code: "0608",
        amount: aporteAmount,
        detail: `Aporte obligatorio ${obligatory}% de S/${base.toFixed(2)}`,
      });
      // 2) Prima de seguro (solo si el porcentaje es mayor que cero). Si el trabajador
      // cumple 65 años en el periodo o ya los cumplió, el importe es 0 y no se descuenta.
      if (rawInsurance > 0) {
        const seguroAmount = insuranceExemptByAge ? 0 : round2(base * (rawInsurance / 100));
        items.push({
          name: `Prima de Seguro AFP ${afp.name}`,
          code: "0606",
          amount: seguroAmount,
          detail: insuranceExemptByAge
            ? `Exento: 65 años o más al cierre del periodo ${this.month}/${this.year}`
            : `Prima de seguro ${rawInsurance}% de S/${base.toFixed(2)}`,
        });
      }
      // 3) Comisión por flujo (solo si el porcentaje es mayor que cero). AFP configuradas
      // con comisión 0 no generan este ítem; la comisión Mixta nunca llega aquí.
      if (commission > 0) {
        const comisionAmount = round2(base * (commission / 100));
        items.push({
          name: `Comisión AFP ${afp.name}`,
          code: "0601",
          amount: comisionAmount,
          detail: `Comisión por flujo ${commission}% de S/${base.toFixed(2)}`,
        });
      }

      // Total AFP = suma de los componentes ya redondeados individualmente.
      const totalAmount = round2(items.reduce((s, i) => s + i.amount, 0));
      const parts = items
        .map(i => i.detail)
        .join(" | ");
      return {
        items,
        totalAmount,
        name: `AFP ${afp.name}`,
        code: items.length === 1 ? items[0].code : "",
        detail: `AFP ${afp.name}: ${parts}`,
      };
    }

    return { items: [], totalAmount: 0, name: "", code: "", detail: `Sistema de pensiones no reconocido: "${pensionSystem}"` };
  }

  /**
   * Calcula todos los conceptos de planilla para el empleado
   * @param {Array} concepts - Lista de conceptos
   * @param {Object} attendanceData - Datos de asistencia
   * @param {number} rmvAmount - RMV vigente
   * @param {Object} extraContext - Datos adicionales para lógica del sistema:
   *   - derechohabientes: lista de derechohabientes del empleado
   *   - late_records: registros de tardanza
   *   - absent_records: registros de inasistencia
   *   - loan_installments: cuotas de préstamo pendientes
   */
  async calculatePayroll(concepts, attendanceData, rmvAmount, extraContext = {}) {
    const context = this.buildContext(attendanceData, rmvAmount, extraContext);

    // Clasificación pensionaria: los conceptos generales y los que duplican el cálculo
    // automático se ignoran (el aporte se calcula por trabajador según su afiliación).
    const pensionPlan = classifyPensionConcepts(this.employee, concepts.filter(c => this.shouldApplyConcept(c)));
    const ignoredPensionKeys = new Set([...pensionPlan.ignored, ...pensionPlan.issues].map(({ concept }) => pensionConceptKey(concept)));

    // Primera pasada: calcular todos los conceptos con el contexto base.
    let groups = this.calculateConceptGroups(concepts, context, ignoredPensionKeys);

    // Variables derivadas — base previsional (remuneración afecta a AFP/ONP):
    // remuneración mensual + remuneración vacacional + asignación familiar
    // + horas extras − descuentos de asistencia (faltas, tardanzas, permisos y
    // salidas anticipadas). Se calculan sobre los conceptos ya ejecutados.
    let derived = computePrevisionalVariables(groups.incomes, groups.deductions, context.attendance_discount_amount);
    Object.assign(context, derived);

    // Segunda pasada: si alguna fórmula dinámica referencia las variables derivadas,
    // recalcular para que reciban sus valores reales en lugar de evaluarse en 0.
    const usesDerived = (concepts || []).some(c =>
      c.is_dynamic && c.calculation_formula &&
      Object.keys(derived).some(k => new RegExp('\\b' + k + '\\b').test(c.calculation_formula))
    );
    if (usesDerived) {
      this.calculationLog = [];
      groups = this.calculateConceptGroups(concepts, context, ignoredPensionKeys);
      derived = computePrevisionalVariables(groups.incomes, groups.deductions, context.attendance_discount_amount);
      Object.assign(context, derived);
    }

    const { incomes, deductions, contributions } = groups;

    // ── Descanso médico: subsidio por incapacidad temporal (código 0916) ──
    // El importe del subsidio afecta SOLO la base AFP del SPP. No integra la base ONP,
    // la base de ESSALUD ni la proyección de renta de quinta categoría (matriz 0916).
    const medicalSubsidy = context.medical_subsidy || null;
    const medicalSubsidyAmount = Math.max(0, Number(context.medical_subsidy_amount) || 0);
    const medicalSubsidizedDays = Math.max(0, Number(context.medical_subsidized_days) || 0);

    // ESSALUD (aportación del empleador): base = máximo(remuneración básica del
    // período, RMV vigente prorrateada por los días NO subsidiados). Se calcula aquí,
    // con los conceptos ya ejecutados, porque la remuneración básica es el importe
    // calculado por el concepto de Remuneración Base. El porcentaje se conserva en la
    // fórmula configurada del concepto.
    (concepts || [])
      .filter((concept) => isEssaludContribution(concept) && this.shouldApplyConcept(concept))
      .forEach((concept) => {
        contributions.push(
          this.calculateEssaludContribution(
            concept,
            context,
            derived.remuneracion_mensual,
            medicalSubsidizedDays
          )
        );
      });

    // Calcular totales — sanitizar cada acumulador para evitar Infinity/NaN propagado
    const safe = (v) => (Number.isFinite(v) && Math.abs(v) <= 500_000 ? v : 0);
    const totalIncome = safe(incomes.reduce((sum, c) => sum + c.calculated_amount, 0));

    // Un concepto explícito pension_contribution activa la misma lógica centralizada.
    const pensionSystemConcept = concepts.find(c => {
      const formula = String(c.calculation_formula || "").trim().toLowerCase();
      return this.shouldApplyConcept(c) &&
        (c.system_logic_type === "pension_contribution" || formula === "pension_contribution");
    });
    // Base pensionaria = remuneración afecta (variables derivadas, ver src/lib/previsionalBase.js):
    // remuneración mensual + remuneración vacacional + asignación familiar + horas extras
    // − descuentos de asistencia. Es la base sobre la que se calculan automáticamente los
    // aportes AFP/ONP según los porcentajes configurados para el sistema de pensiones.
    const pensionBase = safe(derived.remuneracion_afecta);

    // Base de cada sistema previsional para el subsidio 0916:
    //   ONP: la remuneración afecta NO incluye el subsidio.
    //   AFP/SPP: la base incluye el subsidio (reglas del sistema privado).
    const onpPensionBase = pensionBase;
    const afpPensionBase = safe(pensionBase + medicalSubsidyAmount);
    context.onp_pension_base = onpPensionBase;
    context.afp_pension_base = afpPensionBase;
    const pensionBaseForSystem = this.employee?.pension_system === "AFP" ? afpPensionBase : onpPensionBase;

    // Validación pensionaria: si faltan datos de afiliación (sistema de pensiones, AFP
    // asignada) o existen conceptos AFP/ONP ambiguos, la boleta NO
    // se genera y se informa el motivo (el llamador la excluye de la planilla).
    this.pensionValidation = {
      blocked: false,
      // En planilla quincenal no se descuentan aportes: la afiliación no condiciona la boleta.
      issues: this.payrollType === "Quincenal"
        ? []
        : [...getPensionAffiliationIssues(this.employee, context.afp), ...pensionPlan.issues.map((i) => i.reason)],
      ignoredConcepts: pensionPlan.ignored.map((i) => ({ name: i.name, reason: i.reason })),
    };
    this.pensionValidation.blocked = this.pensionValidation.issues.length > 0;
    this.pensionValidation.ignoredConcepts.forEach(({ name, reason }) =>
      this.logCalculation({
        concept: name,
        system_logic_type: "pension_contribution",
        status: "ignored",
        detail: reason,
      })
    );

    // Auto-calcular descuento de AFP/ONP de forma centralizada (única fuente automática).
    // Se calcula DESPUÉS de procesar todos los ingresos para usar la base pensionaria real.
    // Solo se aplica el régimen del trabajador (AFP con su AFP/comisión, u ONP), y se omite
    // en planillas quincenales (sin descuentos) o si la base pensionaria es cero o negativa.
    if (!this.pensionValidation.blocked && this.payrollType !== "Quincenal" && pensionBaseForSystem > 0) {
      const pensionCalc = this.calculatePensionContribution(pensionBaseForSystem, context);
      // Agregar cada componente (aporte obligatorio, prima de seguro, comisión) como
      // un descuento independiente, según la ley peruana.
      (pensionCalc.items || []).forEach((item) => {
        if (item.amount > 0) {
          deductions.push({
            ...(pensionSystemConcept || {}),
            concept_type: "Descuento",
            concept_category: "AFP/ONP",
            concept_name: item.name,
            concept_code: item.code,
            is_dynamic: true,
            system_logic_type: "pension_contribution",
            calculated_amount: item.amount,
            calculation_method: "system_logic",
            applied_date: new Date().toISOString(),
          });
          this.logCalculation({
            concept: item.name,
            system_logic_type: "pension_contribution",
            result: item.amount,
            detail: item.detail,
            status: "success",
          });
        }
      });
    }

    const totalDeductions = safe(deductions.reduce((sum, c) => sum + c.calculated_amount, 0));
    const totalContributions = safe(contributions.reduce((sum, c) => sum + c.calculated_amount, 0));
    const netPay = safe(totalIncome - totalDeductions);

    // Instantánea del descanso médico dentro del resumen persistido (misma fuente para
    // vista previa, boleta, PDF, Excel y contabilidad: no se recalcula por exportador).
    const summary = this.generateSummary(incomes, deductions, contributions, totalIncome, totalDeductions, netPay);
    if (medicalSubsidy) summary.medical_subsidy = {
      ...medicalSubsidy,
      contribution_bases: { onp: onpPensionBase, afp: afpPensionBase,
        essalud: essaludBase(derived.remuneracion_mensual, context.rmv, {
          subsidizedDays: medicalSubsidizedDays, monthDays: new Date(this.year, this.month, 0).getDate(),
        }) },
    };

    return {
      employee: this.employee,
      period: `${this.month}/${this.year}`,
      payrollType: this.payrollType,
      context: context,
      incomes: incomes,
      deductions: deductions,
      contributions: contributions,
      totals: {
        totalIncome,
        totalDeductions,
        totalContributions,
        netPay
      },
      calculationLog: this.calculationLog,
      errors: this.errors,
      pensionValidation: this.pensionValidation,
      summary
    };
  }

  /**
   * Construye el contexto de variables para cálculos
   */
  buildContext(attendanceData, rmvAmount, extraContext = {}) {
    // base_salary SIEMPRE es el salario del contrato (sin modificar)
    // Para fórmulas dinámicas en quincenal, el contexto expone quincenal_amount = base_salary * pct
    const rawSalary = this.employee.base_salary || 0;
    const baseSalary = rawSalary; // Siempre el salario completo del contrato

    const workedDays = attendanceData?.worked_days ??
      (this.payrollType === "Quincenal" ? 15 : 30);

    const regularHours = attendanceData?.regular_hours || 0;
    const overtimeHours = attendanceData?.overtime_hours || 0;

    // Días que remuneran la movilidad: los días trabajados del período más los días
    // de descanso médico que asume el empleador (primeros 20 del año). Los días
    // subsidiados (los que exceden el límite) sí reducen la movilidad. El importe
    // diario sale del costo de movilidad del trabajador (transport_cost), nunca de
    // un importe fijo escrito aquí.
    const employerMedicalDays = Math.max(0, Number(extraContext.medical_subsidy?.employer_days) || 0);
    const attendedDays = Number(attendanceData?.worked_days);
    const movilidadDays = Math.min(
      30,
      movilidadRemunerableDays({
        workedDays: Number.isFinite(attendedDays) ? attendedDays : workedDays,
        employerDays: employerMedicalDays,
      })
    );

    // quincenal_amount: monto del adelanto = base_salary * porcentaje quincenal
    // Disponible como variable en fórmulas dinámicas
    const quincenalAmount = this.payrollType === "Quincenal"
      ? rawSalary * (this.quincenalPct ?? 0.40)
      : rawSalary;

    // Descanso médico: instantánea del período (días 20/21 e importe del subsidio 0916).
    const medicalSubsidy = extraContext.medical_subsidy || null;

    return {
      base_salary: baseSalary,            // Siempre el salario del contrato
      quincenal_amount: quincenalAmount,  // base_salary * % quincenal (útil en fórmulas)
      worked_days: workedDays,
      movilidad_days: movilidadDays,
      regular_hours: regularHours,
      overtime_hours: overtimeHours,
      rmv: rmvAmount || 1130,
      horas_extras_25: attendanceData?.horas_extras_25 || 0,
      horas_extras_35: attendanceData?.horas_extras_35 || 0,
      horas_extras_100: attendanceData?.horas_extras_100 || 0,
      horas_nocturnas: attendanceData?.horas_nocturnas || 0,
      total_income: 0,
      total_deductions: 0,
      transport_cost: this.employee.transport_cost || 0,
      food_cost: this.employee.food_cost || 0,
      activity_cost: this.employee.activity_cost || 0,
      // Base previsional (variables derivadas): se completan tras ejecutar los conceptos.
      remuneracion_mensual: 0,
      remuneracion_vacacional: 0,
      asignacion_familiar: 0,
      horas_extras: 0,
      descuentos_asistencia: 0,
      remuneracion_afecta: 0,
      // Descuentos de asistencia calculados fuera del motor (tardanzas, inasistencias y
      // salidas anticipadas que el llamador aplica por separado). Reducen la base
      // previsional antes de evaluar las fórmulas dinámicas y el aporte AFP/ONP, pero
      // NO se suman a los descuentos del motor (el llamador ya los descuenta del neto).
      attendance_discount_amount: Math.max(0, Number(extraContext.attendance_discount_amount) || 0),
      // Datos adicionales para lógica del sistema
      derechohabientes: extraContext.derechohabientes || [],
      late_records: extraContext.late_records || [],
      absent_records: extraContext.absent_records || [],
      early_departure_records: extraContext.early_departure_records || [],
      loan_installments: extraContext.loan_installments || [],
      afp: extraContext.afp || null,
      enable_tardiness_compensation: extraContext.enable_tardiness_compensation || false,
      // Descanso médico: subsidio por incapacidad temporal (código 0916).
      medical_subsidy: medicalSubsidy,
      medical_subsidy_amount: Math.max(0, Number(medicalSubsidy?.subsidy_amount) || 0),
      medical_subsidized_days: Math.max(0, Number(medicalSubsidy?.subsidized_days) || 0),
    };
  }

  /**
   * Recorre los conceptos y los agrupa por tipo (Ingreso / Descuento / Aportación).
   * Ignora los conceptos pensionarios autogenerados heredados (AFP - ..., ONP sin
   * categoría): el cálculo centralizado los reemplaza para evitar duplicidad y
   * garantizar que los cambios de AFP/porcentajes se reflejen automáticamente.
   */
  calculateConceptGroups(concepts, context, ignoredPensionKeys) {
    const incomes = [];
    const deductions = [];
    const contributions = [];

    for (const concept of concepts || []) {
      // Conceptos pensionarios ignorados por la clasificación (generales, heredados o
      // duplicados del cálculo automático): no se aplican ni alteran el neto.
      if (ignoredPensionKeys && ignoredPensionKeys.has(pensionConceptKey(concept))) {
        continue;
      }
      if (!this.shouldApplyConcept(concept)) {
        continue;
      }
      const formula = String(concept.calculation_formula || "").trim().toLowerCase();
      if (concept.system_logic_type === "pension_contribution" ||
          formula === "pension_contribution" ||
          isLegacyAutoPensionConcept(concept)) {
        continue;
      }
      // ESSALUD se calcula de forma centralizada (ver calculateEssaludContribution):
      // su base es el mayor valor entre la remuneración básica YA ejecutada y la RMV
      // del período, datos que no están disponibles al recorrer los conceptos.
      if (isEssaludContribution(concept)) {
        continue;
      }

      const calculatedConcept = this.calculateConcept(concept, context);

      if (calculatedConcept.concept_type === "Ingreso") {
        incomes.push(calculatedConcept);
      } else if (calculatedConcept.concept_type === "Descuento") {
        deductions.push(calculatedConcept);
      } else if (calculatedConcept.concept_type === "Aportación") {
        contributions.push(calculatedConcept);
      }
    }

    return { incomes, deductions, contributions };
  }

  /**
   * Calcula un concepto individual
   */
  calculateConcept(concept, context) {
    let calculatedAmount = 0;
    let method = 'fixed';

    if (concept.system_logic_type) {
      // Lógica del sistema: el sistema calcula según la lógica implementada
      calculatedAmount = this.applySystemLogic(concept, context);
      method = 'system_logic';
    } else if (concept.is_dynamic && concept.calculation_formula) {
      // Verificar si la fórmula es en realidad una referencia a una lógica del sistema
      // (ej: calculation_formula = "tardiness_discount" sin system_logic_type configurado)
      const formulaTrimmed = String(concept.calculation_formula).trim().toLowerCase();
      if (SYSTEM_LOGIC_TYPES[formulaTrimmed]) {
        calculatedAmount = this.applySystemLogic({ ...concept, system_logic_type: formulaTrimmed }, context);
        method = 'system_logic';
      } else {
        // Cálculo dinámico usando fórmula matemática
        calculatedAmount = this.evaluateFormula(concept.calculation_formula, context);
        method = 'dynamic';
      }
    } else {
      // Monto fijo
      calculatedAmount = parseFloat(concept.amount) || 0;
      method = 'fixed';
    }

    // Sanitizar resultado: evitar Infinity, NaN y valores absurdos
    const safeAmount = (typeof calculatedAmount === 'number' && Number.isFinite(calculatedAmount) && Math.abs(calculatedAmount) <= 500_000)
      ? calculatedAmount
      : 0;

    return {
      ...concept,
      calculated_amount: Math.round(safeAmount * 100) / 100,
      calculation_method: method,
      applied_date: new Date().toISOString()
    };
  }

  /**
   * Determina si un concepto debe aplicarse según periodicidad y fechas
   */
  shouldApplyConcept(concept) {
    if (concept.is_active === false) return false;
    // REGLA ESPECIAL: En planillas quincenales NO aplicar descuentos
    if (this.payrollType === "Quincenal" && concept.concept_type === "Descuento") {
      return false;
    }

    // REGLA: venta de vacaciones y adelanto de gratificación solo existen en la
    // boleta del empleado que tiene el registro del período. Nunca se aplican como
    // concepto general fijo (monto 0) a todos los empleados.
    if (
      (concept.concept_function === "venta_vacaciones" || concept.concept_function === "adelanto_gratificacion") &&
      !(Number(concept.amount) > 0)
    ) {
      return false;
    }

    // REGLA: Verificar applies_to_payroll_types si está configurado en el concepto
    if (concept.applies_to_payroll_types && concept.applies_to_payroll_types.length > 0) {
      if (!concept.applies_to_payroll_types.includes(this.payrollType)) {
        return false; // El concepto NO aplica a este tipo de planilla
      }
    }

    // Verificar si es recurrente o específico del mes/año
    if (concept.is_recurring) {
      return true; // Los conceptos recurrentes siempre se aplican (ya pasaron el filtro de tipo arriba)
    }

    // Verificar si el concepto es para este mes/año específico
    if (concept.month && concept.year) {
      return concept.month === this.month && concept.year === this.year;
    }

    // Verificar fechas de inicio/fin si existen
    if (concept.start_date && concept.end_date) {
      const currentDate = new Date(this.year, this.month - 1, 1);
      const startDate = new Date(concept.start_date);
      const endDate = new Date(concept.end_date);
      
      return currentDate >= startDate && currentDate <= endDate;
    }

    return true; // Por defecto, aplicar el concepto
  }

  /**
   * Registra un cálculo para auditoría
   */
  logCalculation(log) {
    this.calculationLog.push({
      timestamp: new Date().toISOString(),
      ...log
    });
  }

  /**
   * Genera un resumen legible de los cálculos
   */
  generateSummary(incomes, deductions, contributions, totalIncome, totalDeductions, netPay) {
    const mapItem = (c) => ({
      name: c.concept_name,
      concept_code: c.concept_code || "",
      concept_id: c.concept_id || c.id || null,
      concept_function: c.concept_function || null,
      amount: c.calculated_amount,
      method: c.calculation_method,
      formula: c.is_dynamic && !c.system_logic_type ? c.calculation_formula : null,
      system_logic_type: c.system_logic_type || null,
      concept_category: c.concept_category || null,
    });

    return {
      employee: {
        code: this.employee.employee_code,
        name: `${this.employee.first_name} ${this.employee.last_name}`,
        position: this.employee.position,
        department: this.employee.department_name
      },
      period: {
        month: this.month,
        year: this.year,
        type: this.payrollType
      },
      breakdown: {
        incomes: {
          count: incomes.length,
          items: incomes.map(mapItem),
          total: totalIncome
        },
        deductions: {
          count: deductions.length,
          items: deductions.map(c => ({
            ...mapItem(c),
            is_worker_contribution: c.concept_category === "AFP/ONP" || c.concept_category === "Impuestos" || c.is_worker_contribution
          })),
          total: totalDeductions
        },
        contributions: {
          count: contributions.length,
          items: contributions.map(mapItem),
          total: contributions.reduce((sum, c) => sum + c.calculated_amount, 0)
        }
      },
      result: {
        totalIncome: totalIncome,
        totalDeductions: totalDeductions,
        netPay: netPay
      },
      validation: {
        hasErrors: this.errors.length > 0,
        errorCount: this.errors.length,
        errors: this.errors
      }
    };
  }

  /**
   * Exporta el resumen en formato JSON
   */
  exportSummary() {
    return JSON.stringify(this.generateSummary(), null, 2);
  }
}

/**
 * Hook para usar el calculador de planilla
 */
export function usePayrollCalculator() {
  const calculateEmployeePayroll = async (employee, month, year, payrollType, concepts, attendanceData, rmvAmount, quincenalPct = 0.40, extraContext = {}) => {
    const calculator = new PayrollCalculator(employee, month, year, payrollType, quincenalPct);
    return await calculator.calculatePayroll(concepts, attendanceData, rmvAmount, extraContext);
  };

  return { calculateEmployeePayroll };
}

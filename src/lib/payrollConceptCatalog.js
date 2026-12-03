// Catálogo de conceptos de planilla: código y descripción declarados, función del
// concepto en el sistema y validaciones de definición.
//
// Los códigos 1001–1020 son de definición libre por el empleador (Tablas
// Paramétricas de la Planilla Electrónica): el código no determina por sí mismo
// qué significa el concepto, y su descripción es obligatoria. El resto de códigos
// conserva el catálogo existente sin cambios automáticos.

import { isGeneralConceptScope, isPensionConcept } from './pensionConcepts.js';

export const EMPLOYER_DEFINED_MIN = 1001;
export const EMPLOYER_DEFINED_MAX = 1020;

// El código se conserva siempre como texto: "0706" y "1006" mantienen sus ceros.
export const normalizeConceptCode = (code) => String(code ?? "").trim();

export const isEmployerDefinedCode = (code) => {
  const normalized = normalizeConceptCode(code);
  if (!/^\d{4}$/.test(normalized)) return false;
  const numeric = Number(normalized);
  return numeric >= EMPLOYER_DEFINED_MIN && numeric <= EMPLOYER_DEFINED_MAX;
};

// Descripción declarada del concepto (la que se muestra en la boleta).
export const conceptDescription = (concept) =>
  String(concept?.concept_name || concept?.description || "").trim();

const normalizeText = (value) => String(value || "").trim().toLowerCase();

// Funciones del concepto en el sistema. Cada una exige un tipo de concepto
// compatible; no se deduce del código ni de la categoría.
export const CONCEPT_FUNCTIONS = {
  remuneracion: {
    label: "Remuneración",
    concept_type: "Ingreso",
    missingLabel: "el concepto de remuneración",
  },
  no_remunerativo: {
    label: "Ingreso no remunerativo",
    concept_type: "Ingreso",
    missingLabel: "el concepto de ingreso no remunerativo",
  },
  descuento: {
    label: "Descuento",
    concept_type: "Descuento",
    missingLabel: "el concepto de descuento",
  },
  prestamo_entrega: {
    label: "Entrega de préstamo (capital)",
    concept_type: "Ingreso",
    missingLabel: "el concepto de entrega de préstamo",
  },
  prestamo_cuota: {
    label: "Cuota de préstamo",
    concept_type: "Descuento",
    missingLabel: "el concepto de cuota de préstamo",
  },
  compra_cuota: {
    label: "Descuento por compra o deuda sin entrega",
    concept_type: "Descuento",
    missingLabel: "el concepto de descuento por compra o deuda",
  },
  aporte_trabajador: {
    label: "Aporte del trabajador",
    concept_type: "Descuento",
    missingLabel: "el concepto de aporte del trabajador",
  },
  aporte_empleador: {
    label: "Aporte del empleador",
    concept_type: "Aportación",
    missingLabel: "el concepto de aporte del empleador",
  },
  venta_vacaciones: {
    label: "Venta de vacaciones",
    concept_type: "Ingreso",
    missingLabel: "el concepto general de venta de vacaciones",
  },
  adelanto_gratificacion: {
    label: "Adelanto de gratificación",
    concept_type: "Ingreso",
    missingLabel: "el concepto general de adelanto de gratificación",
  },
  otro: {
    label: "Otro",
    concept_type: "",
    missingLabel: "el concepto",
  },
};

// Función con la que se identifica un concepto del catálogo. Se usa la función
// declarada; si no está declarada, se reconoce por la lógica del sistema (los
// conceptos de préstamo existentes ya la tienen) sin reescribir el registro.
export const conceptFunctionOf = (concept) => {
  const declared = String(concept?.concept_function || "").trim();
  if (declared) return declared;
  const logic = String(concept?.system_logic_type || "").trim();
  if (logic === "loan_installment") return "prestamo_cuota";
  return "";
};

const loanDeductionFunctions = ["prestamo_cuota", "compra_cuota"];
const compatibleFunctions = (declared, requested) => declared === requested ||
  (loanDeductionFunctions.includes(declared) && loanDeductionFunctions.includes(requested));

// Solo definiciones generales de préstamos, no asignaciones de cada trabajador.
// Se conservan los descuentos antiguos identificados por categoría o lógica.
export const loanConceptOptions = (catalog = [], fn) => (catalog || []).filter(concept => {
  if (!isGeneralConceptScope(concept)) return false;
  const declared = conceptFunctionOf(concept);
  const matches = declared ? compatibleFunctions(declared, fn) :
    loanDeductionFunctions.includes(fn) && concept.concept_category === "Préstamos";
  return matches && !resolveConceptForFunction([concept], concept.id, fn).error;
});

/**
 * Valida la definición declarada de un concepto antes de guardarlo.
 * @param {Object} concept - { concept_code, concept_name, description, is_active, concept_type }
 * @param {Array} catalog - catálogo completo de conceptos (todas las asignaciones)
 * @param {Object} options - { excludeId } registro que se está editando
 * @returns {{ errors: string[] }}
 */
export const validateConceptDeclaration = (concept, catalog = [], { excludeId = null } = {}) => {
  const errors = [];
  const code = normalizeConceptCode(concept?.concept_code);
  const description = conceptDescription(concept);

  const fn = conceptFunctionOf(concept);
  if (fn && !CONCEPT_FUNCTIONS[fn]) errors.push("Función de concepto inválida.");
  if (CONCEPT_FUNCTIONS[fn]?.concept_type && CONCEPT_FUNCTIONS[fn].concept_type !== concept.concept_type) errors.push("La función no corresponde al tipo de concepto.");
  for (const field of ["is_active", "affects_pension_base"]) {
    if (concept[field] != null && typeof concept[field] !== "boolean") errors.push(`${field} debe ser booleano.`);
  }
  if (!isEmployerDefinedCode(code)) return { errors };

  // Código del rango libre: la descripción declarada es obligatoria.
  if (!description) {
    errors.push(
      `El código ${code} pertenece al rango 1001–1020 (definición libre del empleador): debes indicar la descripción del concepto.`
    );
  }
  if (!String(concept?.description || "").trim()) {
    errors.push(`Para habilitar el código ${code} debes completar la descripción del concepto.`);
  }

  // Misma definición dentro del catálogo: el mismo código no puede describir dos
  // conceptos distintos. Las asignaciones a trabajadores comparten la definición.
  const conflicting = (catalog || []).filter(other => {
    if (!other || other.id === excludeId) return false;
    if (normalizeConceptCode(other.concept_code) !== code) return false;
    const otherDescription = conceptDescription(other);
    if (!otherDescription || !description) return false;
    return normalizeText(otherDescription) !== normalizeText(description) ||
      other.concept_type !== concept.concept_type || (conceptFunctionOf(other) && fn && conceptFunctionOf(other) !== fn) ||
      (other.affects_pension_base != null && concept.affects_pension_base != null && other.affects_pension_base !== concept.affects_pension_base);
  });
  if (conflicting.length > 0) {
    errors.push(
      `El código ${code} ya está definido como «${conceptDescription(conflicting[0])}» en el catálogo. Usa la misma descripción o elige otro código.`
    );
  }

  return { errors };
};

// Busca un concepto del catálogo por identificador (nunca por nombre ni código).
export const findCatalogConcept = (catalog = [], conceptId = "") =>
  (catalog || []).find(concept => concept.id === conceptId) || null;

/**
 * Resuelve el concepto asociado a una función y valida que sea compatible y esté
 * habilitado para nuevas operaciones. Si falta la asociación devuelve un mensaje
 * claro: nunca inventa un código ni clasifica en silencio.
 */
export const resolveConceptForFunction = (catalog = [], conceptId = "", fn = "otro") => {
  const meta = CONCEPT_FUNCTIONS[fn] || CONCEPT_FUNCTIONS.otro;
  const id = String(conceptId || "").trim();
  if (!id) {
    return {
      concept: null,
      error: `Falta asociar ${meta.missingLabel}. Configúralo en el tipo de préstamo o en el préstamo antes de generar la planilla.`,
    };
  }
  const concept = findCatalogConcept(catalog, id);
  if (!concept) {
    return {
      concept: null,
      error: `El concepto asociado a ${meta.missingLabel} ya no existe en el catálogo. Vuelve a seleccionarlo.`,
    };
  }
  if (concept.is_active === false) {
    return {
      concept: null,
      error: `El concepto «${conceptDescription(concept)}» está deshabilitado: habilítalo o selecciona otro para ${meta.missingLabel}.`,
    };
  }
  if (meta.concept_type && concept.concept_type !== meta.concept_type) {
    return {
      concept: null,
      error: `El concepto «${conceptDescription(concept)}» es de tipo ${concept.concept_type || "sin tipo"} y no puede usarse como ${meta.label.toLowerCase()} (requiere ${meta.concept_type}).`,
    };
  }
  if (!normalizeConceptCode(concept.concept_code) || !conceptDescription(concept)) return { concept: null, error: "El concepto asociado requiere código y descripción." };
  const declared = conceptFunctionOf(concept);
  if (["prestamo_entrega", ...loanDeductionFunctions].includes(fn) && isPensionConcept(concept)) {
    return { concept: null, error: "Los conceptos AFP/ONP no pueden asociarse a préstamos o compras." };
  }
  if (declared && !compatibleFunctions(declared, fn)) return { concept: null, error: `La función del concepto no corresponde a ${meta.label}.` };
  const { errors } = validateConceptDeclaration(concept, [], { excludeId: concept.id });
  if (errors.length) return { concept: null, error: errors.join(" ") };
  return { concept, error: "" };
};

// Copia de identificación del concepto que se guarda en el detalle de la boleta.
export const conceptSnapshot = (concept) => ({
  concept_id: concept?.id || null,
  concept_code: normalizeConceptCode(concept?.concept_code),
  concept_name: conceptDescription(concept),
});

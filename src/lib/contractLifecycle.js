// ─────────────────────────────────────────────────────────────────────────────
// Reglas de vigencia de contratos.
//
// El estado del contrato describe su vigencia por fechas, no la firma:
//   Pendiente = existe pero su inicio todavía no llega (no es borrador ni firma).
//   Vigente   = inicio ≤ hoy ≤ fin (o sin fin).
//   Renovado  = terminó y su renovación ya comenzó.
//   Vencido   = terminó sin renovación iniciada.
//
// Todas las fechas se comparan como texto 'YYYY-MM-DD' con el día de Lima, así
// ninguna transición se adelanta ni se atrasa por zona horaria.
// Reglas compartidas con el motor diario del servidor.
// ─────────────────────────────────────────────────────────────────────────────

export const normContractDate = (value) => {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
};

export const contractStatusOf = (contract) => String(contract?.status || "").trim().toLowerCase();

/** Rescindido / anulado / cancelado: el vínculo terminó por decisión, no por fecha. */
export const isCancelledContractStatus = (status) => {
  const s = String(status || "").toLowerCase();
  return s.includes("rescind") || s.includes("anulad") || s.includes("cancelad");
};

export const DRAFT_NOTE_PREFIX = "[BORRADOR AUTOMÁTICO]";

/** Borrador generado por la automatización de renovación: nunca se activa solo. */
export const isDraftContract = (contract) =>
  contractStatusOf(contract) === "borrador" ||
  String(contract?.notes || "").trim().toUpperCase().startsWith(DRAFT_NOTE_PREFIX);

export const addDaysIso = (isoDate, days) => {
  const date = new Date(`${normContractDate(isoDate)}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

export const nextDayIso = (isoDate) => addDaysIso(isoDate, 1);

/** El contrato rige en la fecha indicada si inicio ≤ fecha ≤ fin (fin vacío = sin fin). */
export const contractCoversDate = (contract, dateStr) => {
  const date = normContractDate(dateStr);
  const start = normContractDate(contract?.start_date);
  if (!date || !start || start > date) return false;
  const end = normContractDate(contract?.end_date);
  return !end || end >= date;
};

/** Superposición real de períodos (un contrato sin fin se superpone con todo lo posterior). */
export const dateRangesOverlap = (aStart, aEnd, bStart, bEnd) => {
  const startA = normContractDate(aStart);
  const startB = normContractDate(bStart);
  if (!startA || !startB) return false;
  const endA = normContractDate(aEnd);
  const endB = normContractDate(bEnd);
  if (endA && endA < startB) return false;
  if (endB && endB < startA) return false;
  return true;
};

/** Inicio de renovación: el mismo día del fin o el día siguiente (continuidad del vínculo). */
const isRenewalStart = (start, previousEnd) =>
  !!start && !!previousEnd && (start === previousEnd || start === nextDayIso(previousEnd));

/**
 * Renovación identificada con certeza: mismo trabajador y vigencia continua con el
 * contrato anterior. Sin esa continuidad no se asume relación entre contratos.
 */
export const findRenewalSuccessor = (contract, contracts = []) => {
  const end = normContractDate(contract?.end_date);
  if (!end) return null;
  const successors = contracts
    .filter(
      (c) =>
        c.id !== contract.id &&
        c.employee_id === contract.employee_id &&
        !isCancelledContractStatus(c.status) &&
        !isDraftContract(c) &&
        isRenewalStart(normContractDate(c.start_date), end)
    )
    .sort((a, b) =>
      String(normContractDate(a.start_date) || "").localeCompare(String(normContractDate(b.start_date) || ""))
    );
  return successors.length === 1 ? successors[0] : null;
};

/**
 * Estado que corresponde por fechas. Devuelve null cuando no debe cambiar.
 * No toca rescindidos, cancelados, borradores, indeterminados sin fin, ni
 * contratos ya cerrados (Vencido / Renovado).
 */
export const nextContractStatus = (contract, { today, contracts = [] } = {}) => {
  const status = contractStatusOf(contract);
  if (!status || isCancelledContractStatus(status) || isDraftContract(contract)) return null;
  const start = normContractDate(contract?.start_date);
  const day = normContractDate(today);
  if (!start || !day) return null;

  const end = normContractDate(contract?.end_date);
  const started = start <= day;
  const ended = !!end && end < day;

  if (status === "pendiente") {
    if (ended) return findRenewalSuccessor(contract, contracts) ? "Renovado" : "Vencido";
    return started ? "Vigente" : null;
  }

  if (status === "vigente" && ended) {
    return findRenewalSuccessor(contract, contracts) ? "Renovado" : "Vencido";
  }

  return null;
};

/**
 * Estado a guardar al crear o editar: un inicio futuro se registra como Pendiente.
 * Los estados elegidos explícitamente (Rescindido, Vencido, Renovado, Pendiente) se respetan.
 */
export const resolveContractStatusForSave = (status, startDate, today) => {
  const chosen = String(status || "").trim() || "Vigente";
  if (chosen !== "Vigente") return chosen;
  const start = normContractDate(startDate);
  const day = normContractDate(today);
  if (!start || !day) return chosen;
  return start > day ? "Pendiente" : chosen;
};
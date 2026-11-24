// ─────────────────────────────────────────────────────────────────────────────
// Reglas de vigencia de contratos (día de Lima).
//
// Espejo de src/lib/contractLifecycle.js: las funciones backend no pueden
// importar desde src/, así que la regla se mantiene aquí con el mismo criterio.
//
//   Pendiente = existe pero su inicio todavía no llega.
//   Vigente   = inicio ≤ hoy ≤ fin (o sin fin).
//   Renovado  = terminó y su renovación ya comenzó.
//   Vencido   = terminó sin renovación iniciada.
// ─────────────────────────────────────────────────────────────────────────────

export const LIMA_TZ = "America/Lima";

export function limaToday(now: Date = new Date()): string {
  return now.toLocaleDateString("en-CA", { timeZone: LIMA_TZ });
}

export function normContractDate(value: any): string | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

export function contractStatusOf(contract: any): string {
  return String(contract?.status || "").trim().toLowerCase();
}

export function isCancelledContractStatus(status: any): boolean {
  const s = String(status || "").toLowerCase();
  return s.includes("rescind") || s.includes("anulad") || s.includes("cancelad");
}

export const DRAFT_NOTE_PREFIX = "[BORRADOR AUTOMÁTICO]";

export function isDraftContract(contract: any): boolean {
  return String(contract?.notes || "").trim().toUpperCase().startsWith(DRAFT_NOTE_PREFIX);
}

export function nextDayIso(isoDate: any): string {
  const date = new Date(`${normContractDate(isoDate)}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

export function contractCoversDate(contract: any, dateStr: any): boolean {
  const date = normContractDate(dateStr);
  const start = normContractDate(contract?.start_date);
  if (!date || !start || start > date) return false;
  const end = normContractDate(contract?.end_date);
  return !end || end >= date;
}

export function dateRangesOverlap(aStart: any, aEnd: any, bStart: any, bEnd: any): boolean {
  const startA = normContractDate(aStart);
  const startB = normContractDate(bStart);
  if (!startA || !startB) return false;
  const endA = normContractDate(aEnd);
  const endB = normContractDate(bEnd);
  if (endA && endA < startB) return false;
  if (endB && endB < startA) return false;
  return true;
}

/** Inicio de renovación: el mismo día del fin o el día siguiente (continuidad del vínculo). */
function isRenewalStart(start: string | null, previousEnd: string | null): boolean {
  return !!start && !!previousEnd && (start === previousEnd || start === nextDayIso(previousEnd));
}

/** Renovación identificada con certeza: mismo trabajador y vigencia continua con el anterior. */
export function findRenewalSuccessor(contract: any, contracts: any[] = []): any | null {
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
  return successors[0] || null;
}

/** Estado que corresponde por fechas; null cuando no debe cambiar. */
export function nextContractStatus(contract: any, { today, contracts = [] }: { today: string; contracts?: any[] }): string | null {
  const status = contractStatusOf(contract);
  if (!status || isCancelledContractStatus(status) || isDraftContract(contract)) return null;
  const start = normContractDate(contract?.start_date);
  const day = normContractDate(today);
  if (!start || !day) return null;

  const end = normContractDate(contract?.end_date);
  const started = start <= day;
  const ended = !!end && end < day;

  if (status === "pendiente") {
    if (ended) return "Vencido";
    return started ? "Vigente" : null;
  }

  if (status === "vigente" && ended) {
    return findRenewalSuccessor(contract, contracts) ? "Renovado" : "Vencido";
  }

  return null;
}

/** Contrato efectivo de una fecha: el no cancelado ni borrador que la cubre, de inicio más reciente. */
export function pickEffectiveContract(contracts: any[], dateStr: string): any | null {
  const list = (contracts || []).filter(
    (c) => !isCancelledContractStatus(c.status) && !isDraftContract(c)
  );
  const covering = list.filter((c) => contractCoversDate(c, dateStr));
  covering.sort((a, b) =>
    String(normContractDate(b.start_date) || "").localeCompare(String(normContractDate(a.start_date) || ""))
  );
  return covering[0] || null;
}
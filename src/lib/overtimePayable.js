// Horas extras pagables de un período de planilla.
//
// REGLA ÚNICA (asistencia → autorización → pago)
// - Detectar minutos adicionales en la asistencia NO autoriza su pago.
// - Una jornada aporta horas al pago solo si su destino es "pago" y está
//   autorizada. Las horas pendientes, rechazadas o destinadas a compensación no
//   alimentan conceptos pagables.
// - Un registro manual aporta horas solo si su jornada existe en el período y está
//   autorizada. Si la jornada no se puede verificar (sin vínculo y sin una única
//   jornada en esa fecha), el registro se conserva pero no se paga.
// - Si una jornada tiene un registro manual pagable, sus horas detectadas
//   automáticamente no se suman otra vez: el registro manual documenta la jornada y
//   así no se cuentan dos veces las mismas horas.
//
// Módulo puro: no lee ni escribe la base de datos. La autorización de la jornada se
// recibe como función para que la planilla use la misma regla que Asistencia
// (jornada autorizada o horario vigente que autoriza horas extras).

/** Índice de jornadas por id y por fecha. */
export const buildJourneyIndex = (records = []) => {
  const byId = new Map();
  const byDate = new Map();
  for (const record of records || []) {
    if (!record) continue;
    if (record.id) byId.set(record.id, record);
    const day = String(record.date || "").slice(0, 10);
    if (!day) continue;
    if (!byDate.has(day)) byDate.set(day, []);
    byDate.get(day).push(record);
  }
  return { byId, byDate };
};

/**
 * Jornada de un registro manual: vínculo directo y, para registros anteriores que
 * no guardaron attendance_record_id, la jornada única de la fecha indicada.
 */
export const resolveManualJourney = (manual, index) => {
  if (!manual || !index) return null;
  if (manual.attendance_record_id) return index.byId.get(manual.attendance_record_id) || null;
  const day = String(manual.attendance_date || "").slice(0, 10);
  const matches = day ? (index.byDate.get(day) || []) : [];
  return matches.length === 1 ? matches[0] : null;
};

const isAuthorized = (journey, isJourneyAuthorized) => {
  if (!journey) return false;
  if (typeof isJourneyAuthorized === "function") return isJourneyAuthorized(journey) === true;
  return journey.overtime_authorized === true;
};

/** Horas de una jornada, descontando los minutos destinados a compensar tardanzas. */
const journeyHours = (record, enableCompensation) => {
  const h25 = Number(record?.overtime_hours_25 || 0);
  const h35 = Number(record?.overtime_hours_35 || 0);
  const h100 = Number(record?.overtime_hours_100 || 0);
  if (!enableCompensation || record?.tardiness_compensation_status !== "Activa") {
    return { h25, h35, h100 };
  }
  let pending = (Number(record?.tardiness_compensation_minutes) || 0) / 60;
  if (pending <= 0) return { h25, h35, h100 };
  const d25 = Math.min(h25, pending);
  pending -= d25;
  const d35 = Math.min(h35, pending);
  pending -= d35;
  const d100 = Math.min(h100, pending);
  return { h25: h25 - d25, h35: h35 - d35, h100: h100 - d100 };
};

/** Horas de un registro manual (horas + minutos). */
const manualHours = (record, rate) =>
  Number(record?.[`overtime_hours_${rate}`] || 0) + Number(record?.[`overtime_minutes_${rate}`] || 0) / 60;

export const sumPayableOvertime = ({
  attendanceRecords = [],
  manualRecords = [],
  isJourneyAuthorized = null,
  enableCompensation = false,
} = {}) => {
  const index = buildJourneyIndex(attendanceRecords);

  const payableManual = [];
  let skippedManual = 0;
  for (const manual of manualRecords || []) {
    if (!manual) continue;
    if (manual.status && manual.status !== "Activo") continue;
    if ((manual.overtime_destination || "pago") !== "pago") continue;
    const journey = resolveManualJourney(manual, index);
    if (!isAuthorized(journey, isJourneyAuthorized)) {
      skippedManual += 1;
      continue;
    }
    payableManual.push(manual);
  }

  const manualJourneyIds = new Set(
    payableManual.map((manual) => resolveManualJourney(manual, index)?.id).filter(Boolean)
  );

  const payableJourneys = (attendanceRecords || []).filter((record) => {
    if (!record) return false;
    if ((record.overtime_destination || "pago") !== "pago") return false;
    if (!isAuthorized(record, isJourneyAuthorized)) return false;
    // La jornada documentada por un registro manual pagable no suma otra vez sus
    // horas detectadas automáticamente.
    if (record.id && manualJourneyIds.has(record.id)) return false;
    return true;
  });

  const totals = { hours25: 0, hours35: 0, hours100: 0 };
  for (const record of payableJourneys) {
    const hours = journeyHours(record, enableCompensation);
    totals.hours25 += hours.h25;
    totals.hours35 += hours.h35;
    totals.hours100 += hours.h100;
  }
  for (const manual of payableManual) {
    totals.hours25 += manualHours(manual, 25);
    totals.hours35 += manualHours(manual, 35);
    totals.hours100 += manualHours(manual, 100);
  }
  return { ...totals, skippedManual };
};
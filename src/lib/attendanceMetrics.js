/**
 * Utilitarios de cálculo de métricas de asistencia.
 * Estos métodos NO modifican el AttendanceRecord; solo calculan
 * la cobertura real de la jornada combinando asistencia + justificaciones aprobadas.
 *
 * Soporta turnos nocturnos (horarios que cruzan la medianoche, ej: 18:00 a 06:00).
 */

export const toMin = (t) => {
  if (!t) return 0;
  const [h, m] = String(t).slice(0, 5).split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};

export const fromMin = (m) =>
  `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/**
 * Calcula duración en minutos entre dos horas HH:mm,
 * manejando cruce de medianoche (si fin < inicio, suma 24h).
 */
export const calcDuration = (startMin, endMin) => {
  let d = endMin - startMin;
  if (d < 0) d += 1440;
  return d;
};

/**
 * Calcula la cobertura real de la jornada combinando los intervalos de
 * asistencia real y las justificaciones aprobadas, sin duplicar horas superpuestas.
 *
 * Soporta turnos nocturnos: cuando schedEnd < schedStart (ej: 18:00–06:00),
 * normaliza todos los tiempos relativos al inicio del turno para trabajar
 * en un espacio lineal [0, fullJornada].
 */
/**
 * Obtiene la primera entrada y la última salida registradas del día,
 * considerando todos los segmentos de marcación disponibles (1-4).
 * Calcula por orden cronológico, no por orden de segmento.
 * Si un segmento termina a una hora menor que su entrada, interpreta
 * la salida como del día siguiente (cruce de medianoche).
 *
 * Entradas: record con clock_in/clock_out (1-4 segmentos).
 * Resultado: { firstClockIn, lastClockOut } en formato "HH:mm" o null.
 * Reglas: firstClockIn = mínima entrada; lastClockOut = máxima salida
 * (con +1440 min si el segmento cruza medianoche). Conserva las
 * marcaciones originales (devuelve HH:mm sin modificar valores).
 */
export const getSegmentClockTimes = (record) => {
  if (!record) return { firstClockIn: null, lastClockOut: null };
  const segFields = [
    ["clock_in", "clock_out"],
    ["clock_in_2", "clock_out_2"],
    ["clock_in_3", "clock_out_3"],
    ["clock_in_4", "clock_out_4"],
  ];
  const start = toMin(record.scheduled_start);
  const end = toMin(record.scheduled_end);
  const nightShift = Boolean(record.scheduled_start && record.scheduled_end) && end < start;
  const chronological = value => {
    const minutes = toMin(value);
    return nightShift && minutes < (start + end) / 2 ? minutes + 1440 : minutes;
  };
  let firstClockInMin = null;
  let lastClockOutMin = null;
  for (const [inField, outField] of segFields) {
    const ci = record[inField] ? String(record[inField]).slice(0, 5) : null;
    const co = record[outField] ? String(record[outField]).slice(0, 5) : null;
    if (ci) {
      const inMin = chronological(ci);
      if (firstClockInMin === null || inMin < firstClockInMin) firstClockInMin = inMin;
    }
    if (co) {
      let outMin = chronological(co);
      // If clock_out < clock_in of the same segment, it crosses midnight
      if (ci) {
        const inMin = chronological(ci);
        if (outMin < inMin) outMin += 1440;
      }
      if (lastClockOutMin === null || outMin > lastClockOutMin) lastClockOutMin = outMin;
    }
  }
  const firstClockIn = firstClockInMin !== null ? fromMin(firstClockInMin % 1440) : null;
  const lastClockOut = lastClockOutMin !== null ? fromMin(lastClockOutMin % 1440) : null;
  return { firstClockIn, lastClockOut };
};

export function calcEffectiveMetrics({
  record,
  approvedIncidents = [],
  schedStart,
  schedEnd,
  breakMinutes = 60,
  breakStart = null,
  isUnscheduledDay = false,
}) {
  // ── Día libre / sin horario programado, con marcaciones válidas ──────────
  // Cuando no existe horario para la fecha (o es "Día libre"), no se recortan
  // las marcaciones a un horario predeterminado (09:00–18:00).
  //   Horas Marcadas = Σ (Salida − Entrada) por segmento (resta directa)
  //   Horas Efectivas = Horas Marcadas + Horas Justificadas − Refrigerio (una vez, ≥ 0)
  if (isUnscheduledDay) {
    const segFields = [
      ["clock_in", "clock_out"],
      ["clock_in_2", "clock_out_2"],
      ["clock_in_3", "clock_out_3"],
      ["clock_in_4", "clock_out_4"],
    ];
    const clockIntervals = [];
    for (const [inField, outField] of segFields) {
      const ci = record?.[inField] ? String(record[inField]).slice(0, 5) : null;
      const co = record?.[outField] ? String(record[outField]).slice(0, 5) : null;
      if (ci && co) {
        let d = toMin(co) - toMin(ci);
        if (d < 0) d += 1440; // cruce de medianoche
        clockIntervals.push([toMin(ci), toMin(ci) + Math.max(0, d)]);
      }
    }
    clockIntervals.sort((a, b) => a[0] - b[0]);
    const mergedClock = [];
    for (const [start, end] of clockIntervals) {
      if (!mergedClock.length || start > mergedClock[mergedClock.length - 1][1]) mergedClock.push([start, end]);
      else mergedClock[mergedClock.length - 1][1] = Math.max(mergedClock[mergedClock.length - 1][1], end);
    }
    const rawMins = mergedClock.reduce((sum, [start, end]) => sum + end - start, 0);
    // Unión de intervalos justificados aprobados (sin duplicar superpuestos)
    const justIntervals = [];
    for (const inc of approvedIncidents) {
      if (inc.full_day_justification) continue; // sin horario → no se computa día completo
      const js = inc.justified_time_start;
      const je = inc.justified_time_end;
      if (!js || !je) continue;
      justIntervals.push([toMin(js), toMin(je)]);
    }
    justIntervals.sort((a, b) => a[0] - b[0]);
    const mergedJust = [];
    for (const [s, e] of justIntervals) {
      if (mergedJust.length === 0 || s > mergedJust[mergedJust.length - 1][1]) {
        mergedJust.push([s, e]);
      } else {
        mergedJust[mergedJust.length - 1][1] = Math.max(mergedJust[mergedJust.length - 1][1], e);
      }
    }
    let justMins = 0;
    for (const [s, e] of mergedJust) {
      let d = e - s;
      if (d < 0) d += 1440;
      justMins += Math.max(0, d);
    }
    const effectiveBreak = Math.max(0, breakMinutes);
    const totalMins = Math.max(0, rawMins + justMins - effectiveBreak);
    return {
      rawWorkedHours: Math.max(0, rawMins - effectiveBreak) / 60,
      justifiedHours: justMins / 60,
      totalWorkedHours: totalMins / 60,
      fullDayHours: 0,
      baseLateMinutes: 0,
      remainingLateMinutes: 0,
      lateMinutesJustified: 0,
      coverageMinutes: totalMins,
      intervals: [],
      isUnscheduledDay: true,
    };
  }

  const schedStartMin = toMin(schedStart);
  const schedEndMin   = toMin(schedEnd);
  const isNightShift  = schedEndMin < schedStartMin;

  const fullJornada = isNightShift
    ? (schedEndMin - schedStartMin + 1440)
    : Math.max(0, schedEndMin - schedStartMin);

  // Regla: si la jornada programada es menor a 6 horas (360 min), no se descuenta el break
  if (fullJornada < 360) breakMinutes = 0;

  // Normalize: for night shifts, maps times to shift-relative [0..1440) space
  const norm = (t) => {
    if (!isNightShift) return t;
    return t < (schedStartMin + schedEndMin) / 2
      ? t + 1440 - schedStartMin
      : t - schedStartMin;
  };

  const normSchedStart = isNightShift ? 0 : schedStartMin;
  const normSchedEnd   = isNightShift ? fullJornada : schedEndMin;

  // Break handling
  let effectiveBreakMin = 0;
  let normBreakStartVal = null;
  if (breakMinutes > 0) {
    if (breakStart) {
      const bsNorm = isNightShift ? norm(toMin(breakStart)) : toMin(breakStart);
      if (bsNorm <= normSchedEnd) {
        normBreakStartVal = bsNorm;
        const beNorm = bsNorm + breakMinutes;
        effectiveBreakMin = Math.max(0, Math.min(beNorm, normSchedEnd) - Math.max(bsNorm, normSchedStart));
      }
    } else {
      effectiveBreakMin = Math.min(breakMinutes, fullJornada);
    }
  }
  const fullDayMins = Math.max(0, fullJornada - effectiveBreakMin);

  // ── Build intervals in normalized space ─────────────────────────────────
  // Clock intervals: real marked time (all segments). NOT clipped to schedule
  // — pre-shift and post-shift time is preserved for additional-time calc.
  // Justified intervals: approved incidents (within schedule).
  // Kept separate so raw worked hours reflect only real presence and
  // justified hours are reported independently (per requirement).
  const segFields = [
    ["clock_in", "clock_out"],
    ["clock_in_2", "clock_out_2"],
    ["clock_in_3", "clock_out_3"],
    ["clock_in_4", "clock_out_4"],
  ];
  const clockIntervals = [];
  for (const [inField, outField] of segFields) {
    const ci = record?.[inField]  ? String(record[inField]).slice(0, 5)  : null;
    const co = record?.[outField] ? String(record[outField]).slice(0, 5) : null;
    if (ci && co) {
      let nIn  = norm(toMin(ci));
      let nOut = norm(toMin(co));

      // Midnight-crossing segment (even for diurnal shifts):
      // if clock_out < clock_in, the end is the next day.
      if (nOut < nIn) nOut += 1440;
      if (nOut >= nIn) clockIntervals.push([nIn, nOut]);
    }
    // Marcaciones incompletas (solo entrada, sin salida): NO se inventa una
    // salida. El segmento no contribuye a horas trabajadas ni a cobertura.
    // La tardanza sí se calcula desde la entrada (ver sección de tardanza).
  }
  const justifiedIntervals = [];
  for (const inc of approvedIncidents) {
    if (inc.full_day_justification) {
      justifiedIntervals.push([normSchedStart, normSchedEnd]);
    } else {
      let jStart = norm(toMin(inc.justified_time_start || schedStart));
      let jEnd   = norm(toMin(inc.justified_time_end   || schedEnd));

      if (jEnd > jStart) justifiedIntervals.push([jStart, jEnd]);
    }
  }

  // ── Pure helpers for interval math (reusable, documented) ───────────────
  /** Union-merge a list of [start, end] intervals (removes overlaps). */
  const mergeIntervals = (intervals) => {
    const sorted = [...intervals].filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0]);
    const out = [];
    for (const [s, e] of sorted) {
      if (out.length === 0 || s > out[out.length - 1][1]) out.push([s, e]);
      else out[out.length - 1][1] = Math.max(out[out.length - 1][1], e);
    }
    return out;
  };
  /** Total duration (minutes) of merged intervals. */
  const unionDuration = (merged) => merged.reduce((sum, [s, e]) => sum + (e - s), 0);
  /** Minutes of break that overlap the given merged intervals. */
  const breakOverlapWith = (merged) => {
    if (normBreakStartVal === null || breakMinutes <= 0) return 0;
    const bEnd = normBreakStartVal + breakMinutes;
    let ov = 0;
    for (const [s, e] of merged) {
      const oS = Math.max(s, normBreakStartVal);
      const oE = Math.min(e, bEnd);
      if (oE > oS) ov += (oE - oS);
    }
    return ov;
  };
  /** Duration (minutes) of merged intervals within [lo, hi]. */
  const intersectionDuration = (merged, lo, hi) => {
    let total = 0;
    for (const [s, e] of merged) {
      const iS = Math.max(s, lo);
      const iE = Math.min(e, hi);
      if (iE > iS) total += (iE - iS);
    }
    return total;
  };
  /** Duration (minutes) of merged intervals outside [lo, hi] (before + after). */
  const outsideDuration = (merged, lo, hi) => {
    let total = 0;
    for (const [s, e] of merged) {
      if (s < lo) total += Math.min(e, lo) - s;
      if (e > hi) total += e - Math.max(s, hi);
    }
    return Math.max(0, total);
  };

  // ── Merge clock intervals (real marked time, no duplication) ────────────
  const mergedClock = mergeIntervals(clockIntervals);

  // ── Break deduction for raw clock time (applied once) ───────────────────
  // When breakStart is known: deduct only the overlap with clock intervals.
  // When breakStart is null: deduct the flat break amount (once).
  let rawBreakMin;
  if (normBreakStartVal !== null && breakMinutes > 0) {
    rawBreakMin = breakOverlapWith(mergedClock);
  } else if (breakMinutes > 0) {
    rawBreakMin = effectiveBreakMin;
  } else {
    rawBreakMin = 0;
  }

  // ── Raw worked hours: union of clock segments minus break (once) ────────
  // NOT capped at fullDayMins — reflects total real presence time.
  const rawWorkedMin = Math.max(0, unionDuration(mergedClock) - rawBreakMin);

  // ── Ordinary hours: marked time within schedule, minus break ────────────
  const rawOrdinaryMin = Math.max(0,
    intersectionDuration(mergedClock, normSchedStart, normSchedEnd) - rawBreakMin
  );

  // ── Additional minutes: marked time outside schedule (before + after) ──
  // Separated from authorized HE. Authorization does NOT alter this value.
  const additionalMin = outsideDuration(mergedClock, normSchedStart, normSchedEnd);

  // ── Coverage: clock + justified (union), clipped to schedule ────────────
  // Used for payroll worked-hours (ordinary + justified within jornada).
  const mergedCoverage = mergeIntervals([...clockIntervals, ...justifiedIntervals]);
  const mergedCoverageClipped = mergeIntervals(
    mergedCoverage.map(([s, e]) => [Math.max(s, normSchedStart), Math.min(e, normSchedEnd)])
  );
  let coverageMins = Math.max(0, unionDuration(mergedCoverageClipped) - breakOverlapWith(mergedCoverageClipped));
  if (normBreakStartVal === null && breakMinutes > 0 && coverageMins > fullJornada / 2) {
    coverageMins = Math.max(0, coverageMins - effectiveBreakMin);
  }
  const totalWorkedMins  = Math.min(coverageMins, fullDayMins);
  const totalWorkedHours = totalWorkedMins / 60;

  // ── Justified hours: ordinary coverage not coming from real marks ──────
  const justifiedHours = Math.max(0, totalWorkedHours - rawOrdinaryMin / 60);

  // ── Lateness (from earliest clock_in across all segments) ────────────────
  let earliestClockInNorm = null;
  for (const [inField] of segFields) {
    const ci = record?.[inField] ? String(record[inField]).slice(0, 5) : null;
    if (!ci) continue;
    let nIn = norm(toMin(ci));

    if (earliestClockInNorm === null || nIn < earliestClockInNorm) {
      earliestClockInNorm = nIn;
    }
  }
  let baseLateMin = 0;
  if (earliestClockInNorm !== null) {
    baseLateMin = (earliestClockInNorm <= fullJornada)
      ? Math.max(0, earliestClockInNorm - normSchedStart)
      : 0;
  }

  let effectiveStartMin = earliestClockInNorm;
  for (const inc of approvedIncidents) {
    if (inc.full_day_justification) {
      effectiveStartMin = normSchedStart;
      break;
    }
    let jStart = norm(toMin(inc.justified_time_start || schedStart));

    if (effectiveStartMin === null || jStart < effectiveStartMin) {
      effectiveStartMin = jStart;
    }
  }

  const remainingLateMinutes =
    effectiveStartMin !== null
      ? Math.max(0, effectiveStartMin - normSchedStart)
      : baseLateMin;

  return {
    rawWorkedHours:        rawWorkedMin / 60,   // real marked time (union, minus break)
    ordinaryHours:         rawOrdinaryMin / 60, // marked time within schedule (minus break)
    additionalMinutes:     additionalMin,       // marked time outside schedule (pre + post)
    justifiedHours,                             // approved-incident time within schedule
    totalWorkedHours,                           // ordinary + justified (for payroll, capped at jornada)
    fullDayHours:          fullDayMins / 60,
    baseLateMinutes:       baseLateMin,
    remainingLateMinutes,
    lateMinutesJustified:  Math.max(0, baseLateMin - remainingLateMinutes),
    coverageMinutes:       totalWorkedMins,
    intervals:             mergedCoverageClipped,
  };
}

/**
 * Calcula las horas programadas (netas, después de break) para un registro.
 * Si el turno es mayor a 6h, descuenta 1h de break por defecto.
 * Soporta turnos nocturnos (cruce de medianoche).
 */
export const computeScheduledHours = (record) => {
  if (!record?.scheduled_start || !record?.scheduled_end) return 0;
  const start = toMin(record.scheduled_start);
  const end = toMin(record.scheduled_end);
  let diff = end - start;
  if (diff < 0) diff += 1440;
  const hours = diff / 60;
  const breakHours = hours > 6 ? 1 : 0;
  return Math.max(0, hours - breakHours);
};

export const getScheduleForDate = (schedule, date) => {
  if (!schedule) return null;
  const dayOfWeek = date.getDay();
  const dayMap = {
    0: ["sunday_start", "sunday_end"],
    1: ["monday_start", "monday_end"],
    2: ["tuesday_start", "tuesday_end"],
    3: ["wednesday_start", "wednesday_end"],
    4: ["thursday_start", "thursday_end"],
    5: ["friday_start", "friday_end"],
    6: ["saturday_start", "saturday_end"],
  };
  const [startField, endField] = dayMap[dayOfWeek];
  const start = schedule[startField];
  const end = schedule[endField];
  if (!start || !end) return null;
  return { start, end };
};

export const computeScheduledHoursFromSchedule = (schedule, date) => {
  const sched = getScheduleForDate(schedule, date);
  if (!sched) return 0;
  const startMin = toMin(sched.start);
  const endMin = toMin(sched.end);
  let diff = endMin - startMin;
  if (diff < 0) diff += 1440;
  const hours = diff / 60;
  const breakMin = schedule?.break_duration_minutes ?? 60;
  const breakHours = hours > 6 ? breakMin / 60 : 0;
  return Math.max(0, hours - breakHours);
};

/**
 * Minutos trabajados realmente después de la hora programada de salida.
 * Usa la unión de intervalos de todos los segmentos (no cuenta huecos
 * entre segmentos ni duplica tiempos superpuestos).
 * Soporta turnos nocturnos y segmentos que cruzan medianoche.
 *
 * Entradas: record con clock_in/clock_out (1-4 segmentos) y scheduled_end.
 * Resultado: minutos trabajados después de scheduled_end (≥ 0).
 * Reglas: solo considera tiempo POSTERIOR al horario realmente marcado
 * (para compensación de tardanza). No cuenta el hueco entre segmentos.
 */
export const getAdditionalMinutes = (record) => {
  if (!record || !record.scheduled_end) return 0;
  const schedStartMin = toMin(record.scheduled_start || "00:00");
  const schedEndMin   = toMin(record.scheduled_end);
  const isNightShift  = schedEndMin < schedStartMin;
  const fullJornada   = isNightShift
    ? (schedEndMin - schedStartMin + 1440)
    : Math.max(0, schedEndMin - schedStartMin);
  const norm = (t) => isNightShift
    ? (t < (schedStartMin + schedEndMin) / 2 ? t + 1440 : t) - schedStartMin
    : t;
  const normSchedEnd = isNightShift ? fullJornada : schedEndMin;

  const segFields = [
    ["clock_in", "clock_out"],
    ["clock_in_2", "clock_out_2"],
    ["clock_in_3", "clock_out_3"],
    ["clock_in_4", "clock_out_4"],
  ];
  const intervals = [];
  for (const [inField, outField] of segFields) {
    const ci = record[inField]  ? String(record[inField]).slice(0, 5)  : null;
    const co = record[outField] ? String(record[outField]).slice(0, 5) : null;
    if (!ci || !co) continue;
    let nIn  = norm(toMin(ci));
    let nOut = norm(toMin(co));

    if (nOut < nIn) nOut += 1440; // midnight crossing
    if (nOut > normSchedEnd) {
      intervals.push([Math.max(nIn, normSchedEnd), nOut]);
    }
  }
  // Merge overlapping intervals (no duplication)
  intervals.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [s, e] of intervals) {
    if (merged.length === 0 || s > merged[merged.length - 1][1]) merged.push([s, e]);
    else merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], e);
  }
  return merged.reduce((sum, [s, e]) => sum + (e - s), 0);
};

/**
 * Minutos trabajados ANTES de la hora programada de entrada.
 * Usa la primera entrada registrada del día (todos los segmentos).
 *
 * Entradas: record con clock_in (1-4 segmentos) y scheduled_start.
 * Resultado: minutos de llegada anticipada (≥ 0).
 * Reglas: solo considera tiempo ANTERIOR al horario.
 */
export const getPreShiftMinutes = (record) => {
  if (!record) return 0;
  const { firstClockIn } = getSegmentClockTimes(record);
  if (!firstClockIn || !record.scheduled_start) return 0;
  const start = toMin(record.scheduled_start);
  const end = toMin(record.scheduled_end);
  let first = toMin(firstClockIn);
  if (record.scheduled_end && end < start && first < (start + end) / 2) first += 1440;
  return Math.max(0, start - first);
};

/**
 * Tiempo adicional total (minutos fuera del horario programado).
 * Suma minutos previos a la entrada y posteriores a la salida.
 * Este valor es independiente de la autorización de HE.
 *
 * Entradas: record con marcaciones y scheduled_start/scheduled_end.
 * Resultado: minutos totales fuera del horario (pre + post).
 * Reglas: la autorización de HE no altera este valor.
 */
export const getTotalAdditionalMinutes = (record) => {
  return getPreShiftMinutes(record) + getAdditionalMinutes(record);
};

/**
 * Minutos de salida anticipada de un registro: diferencia entre la hora
 * programada de salida y la última marcación de salida real, descontando
 * períodos cubiertos por justificaciones aprobadas.
 *
 * Reglas:
 * - Si no hay ninguna marcación de salida (clock_out), retorna 0: NO se
 *   interpreta una marcación ausente como salida anticipada.
 * - Soporta turnos nocturnos (cruce de medianoche) y segmentos múltiples.
 * - Excluye períodos cubiertos por justificaciones aprobadas (parciales o
 *   de día completo) para evitar descuentos duplicados.
 * - Si la justificación cubre todo el día (full_day_justification), retorna 0.
 *
 * @param {Object} record - Registro de asistencia con clock_in/clock_out y scheduled_end
 * @param {Array} approvedIncidents - Incidentes aprobados con justificación de tiempo
 * @returns {number} Minutos de salida anticipada (≥ 0)
 */
export const getEarlyDepartureMinutes = (record, approvedIncidents = [], schedule = {}) => {
  if (!record || !record.scheduled_end) return 0;
  if (['Vacaciones', 'Permiso sin goce', 'Ausente'].includes(record.status) || record.is_absent || schedule.exempt_from_clocking) return 0;
  if (['', '_2', '_3', '_4'].some(suffix => record[`clock_in${suffix}`] && !record[`clock_out${suffix}`])) return 0;

  const schedStartMin = toMin(record.scheduled_start || "00:00");
  const schedEndMin   = toMin(record.scheduled_end);
  const isNightShift  = schedEndMin < schedStartMin;
  const fullJornada   = isNightShift
    ? (schedEndMin - schedStartMin + 1440)
    : Math.max(0, schedEndMin - schedStartMin);
  const norm = (t) => isNightShift ? (t - schedStartMin + 1440) % 1440 : t;
  const normSchedEnd = isNightShift ? fullJornada : schedEndMin;

  // Full-day justification → no hay salida anticipada
  if (approvedIncidents.some(inc => inc.full_day_justification)) return 0;

  // Encontrar la última marcación de salida entre todos los segmentos
  const segFields = [
    ["clock_in", "clock_out"],
    ["clock_in_2", "clock_out_2"],
    ["clock_in_3", "clock_out_3"],
    ["clock_in_4", "clock_out_4"],
  ];
  let lastClockOutNorm = null;
  for (const [inField, outField] of segFields) {
    const co = record[outField] ? String(record[outField]).slice(0, 5) : null;
    if (!co) continue;
    let nOut = norm(toMin(co));
    const ci = record[inField] ? String(record[inField]).slice(0, 5) : null;
    if (ci) {
      let nIn = norm(toMin(ci));
      if (isNightShift && nIn > fullJornada) nIn = 0;
      if (nOut < nIn) nOut += 1440; // cruce de medianoche del segmento
    }
    if (lastClockOutNorm === null || nOut > lastClockOutNorm) lastClockOutNorm = nOut;
  }

  // Sin marcación de salida → no interpretar como salida anticipada
  if (lastClockOutNorm === null) return 0;

  // Si trabajó hasta o después de la hora programada de salida → 0
  if (lastClockOutNorm >= normSchedEnd) return 0;

  // Minutos brutos de salida anticipada
  let earlyMin = Math.max(0, normSchedEnd - lastClockOutNorm);

  // Excluir períodos cubiertos por justificaciones aprobadas (parciales)
  const covered = [];
  for (const inc of approvedIncidents) {
    if (inc.full_day_justification) continue;
    if (!inc.justified_time_start || !inc.justified_time_end) continue;
    let jStart = norm(toMin(inc.justified_time_start));
    let jEnd   = norm(toMin(inc.justified_time_end));
    if (isNightShift && jStart > fullJornada) jStart = 0;
    if (jEnd < jStart) jEnd += 1440;
    const oS = Math.max(jStart, lastClockOutNorm);
    const oE = Math.min(jEnd, normSchedEnd);
    if (oE > oS) covered.push([oS, oE]);
  }

  // Restar el refrigerio únicamente cuando su horario está definido.
  if (schedule.break_start && Number(schedule.break_duration_minutes) > 0) {
    const start = norm(toMin(schedule.break_start));
    const end = start + Number(schedule.break_duration_minutes);
    const from = Math.max(start, lastClockOutNorm), to = Math.min(end, normSchedEnd);
    if (to > from) covered.push([from, to]);
  }
  covered.sort((a, b) => a[0] - b[0]);
  let justifiedOverlap = 0, previousEnd = lastClockOutNorm;
  for (const [from, to] of covered) {
    justifiedOverlap += Math.max(0, to - Math.max(from, previousEnd));
    previousEnd = Math.max(previousEnd, to);
  }
  return Math.max(0, earlyMin - justifiedOverlap);
};

/**
 * Tardanza efectiva de un registro, descontando los minutos compensados
 * cuando la compensación está activa y la funcionalidad está habilitada.
 * No modifica late_minutes; solo calcula el valor efectivo en el punto de consumo.
 */
export const getEffectiveLateMinutes = (record, enableCompensation) => {
  if (!enableCompensation) return record?.late_minutes || 0;
  const compMin = record?.tardiness_compensation_status === "Activa"
    ? (record.tardiness_compensation_minutes || 0)
    : 0;
  return Math.max(0, (record?.late_minutes || 0) - compMin);
};

/**
 * Horas extras efectivas de un registro, descontando los minutos compensados
 * (que no deben contabilizarse simultáneamente como HE).
 * Descuenta primero de HE 25%, luego de HE 35%.
 */
export const getEffectiveOvertime = (record, enableCompensation) => {
  const ot25 = Number(record?.overtime_hours_25 || 0);
  const ot35 = Number(record?.overtime_hours_35 || 0);
  const ot100 = Number(record?.overtime_hours_100 || 0);
  const base = { overtime_hours_25: ot25, overtime_hours_35: ot35, overtime_hours_100: ot100 };
  if (!enableCompensation) return base;
  const compMin = record?.tardiness_compensation_status === "Activa"
    ? (record.tardiness_compensation_minutes || 0)
    : 0;
  if (compMin <= 0) return base;
  const compHours = compMin / 60;
  const deduct25 = Math.min(ot25, compHours);
  const remainingComp = compHours - deduct25;
  const deduct35 = Math.min(ot35, remainingComp);
  const deduct100 = Math.min(ot100, remainingComp - deduct35);
  return {
    overtime_hours_25: Math.max(0, ot25 - deduct25),
    overtime_hours_35: Math.max(0, ot35 - deduct35),
    overtime_hours_100: Math.max(0, ot100 - deduct100),
  };
};

/**
 * Horas extras netas de una tasa (25, 35 o 100) después de descontar horas
 * pendientes de compensar. El descuento se aplica siempre en el mismo orden
 * (primero 25%, luego 35% y por último 100%) para que las tres tasas se
 * comporten igual en las vistas y reportes de asistencia.
 */
export const getNetOvertimeHours = (record, pendingCompHours, rate) => {
  const rates = [25, 35, 100];
  let remaining = Math.max(0, Number(pendingCompHours) || 0);
  const values = {};
  rates.forEach((r) => { values[r] = Number(record?.[`overtime_hours_${r}`] || 0); });
  rates.forEach((r) => {
    const deducted = remaining > 0 ? Math.min(values[r], remaining) : 0;
    values[r] -= deducted;
    remaining -= deducted;
  });
  return values[rate] ?? 0;
};

/**
 * Ventana de emparejamiento de compensación: una tardanza puede compensarse con
 * horas extras del mismo día o de hasta 30 días calendario posteriores.
 * Regla única para selección de días, autocompletado, resumen y guardado.
 * El cambio de mes o de año NO bloquea el emparejamiento: la ventana se mide en
 * días calendario reales, no por pertenencia al mismo mes.
 */
export const COMPENSATION_MATCH_WINDOW_DAYS = 30;

/**
 * Indica si las horas extras de overtimeDate pueden compensar la tardanza de
 * tardanzaDate: mismo día o hasta maxDaysAfter días calendario posteriores.
 * Devuelve false si las HE son anteriores a la tardanza (no se compensa hacia atrás).
 */
export const isWithinCompensationWindow = (
  tardanzaDate,
  overtimeDate,
  maxDaysAfter = COMPENSATION_MATCH_WINDOW_DAYS
) => {
  if (!tardanzaDate || !overtimeDate) return false;
  const t = new Date(String(tardanzaDate).slice(0, 10) + "T00:00:00");
  const o = new Date(String(overtimeDate).slice(0, 10) + "T00:00:00");
  const diff = Math.round((o - t) / 86400000);
  return diff >= 0 && diff <= maxDaysAfter;
};

/**
 * Calcula la compensación cruzada entre días: asigna minutos compensables
 * (HE) de días posteriores a tardanzas de días anteriores, hasta maxDaysAfter
 * días calendario después de la tardanza (cruce de mes y año permitido).
 *
 * Algoritmo voraz: para cada día de tardanza (de más antiguo a más reciente),
 * usa minutos compensables del día elegible más antiguo que tenga saldo
 * disponible. Evita reutilizar el mismo minuto compensable.
 *
 * @param {Array} tardanzaDays - [{ date, lateMinutes }] días con tardanza > 0
 * @param {Array} compensableDays - [{ date, overtimeMinutes }] días con HE > 0
 * @param {number} maxDaysAfter - máx. días después de la tardanza (default 30)
 * @returns {Object} { assignments, remainingTardanza, remainingCompensable, totalCompensated }
 */
export const computeCrossDayCompensation = (tardanzaDays, compensableDays, maxDaysAfter = COMPENSATION_MATCH_WINDOW_DAYS) => {
  const tDays = [...tardanzaDays]
    .filter(d => d.lateMinutes > 0)
    .sort((a, b) => a.date.localeCompare(b.date));

  const compMap = new Map();
  for (const d of compensableDays) {
    if (d.overtimeMinutes > 0) {
      compMap.set(d.date, { date: d.date, available: d.overtimeMinutes, used: 0 });
    }
  }

  const assignments = [];

  for (const tDay of tDays) {
    let remaining = tDay.lateMinutes;
    const eligible = [...compMap.values()]
      .filter(c => {
        if (c.available - c.used <= 0) return false;
        // Ventana de 30 días calendario (mismo día incluido). Sin restricción de
        // mismo mes: un emparejamiento válido que cruza mes o año se permite.
        return isWithinCompensationWindow(tDay.date, c.date, maxDaysAfter);
      })
      .sort((a, b) => a.date.localeCompare(b.date));

    for (const comp of eligible) {
      if (remaining <= 0) break;
      const avail = comp.available - comp.used;
      if (avail <= 0) continue;
      const use = Math.min(remaining, avail);
      assignments.push({ tardanzaDate: tDay.date, compensableDate: comp.date, minutes: use });
      comp.used += use;
      remaining -= use;
    }
  }

  const remainingTardanza = tDays.map(t => {
    const comp = assignments.filter(a => a.tardanzaDate === t.date).reduce((s, a) => s + a.minutes, 0);
    return { date: t.date, minutes: t.lateMinutes - comp };
  });

  const remainingCompensable = [...compMap.values()].map(c => ({
    date: c.date, minutes: c.available - c.used,
  }));

  const totalCompensated = assignments.reduce((s, a) => s + a.minutes, 0);

  return { assignments, remainingTardanza, remainingCompensable, totalCompensated };
};

/**
 * Matching cruzado de compensación que incluye horas extras de los últimos
 * días del mes inmediatamente anterior. Consume PRIMERO las horas del mes
 * anterior (saldo permitido, sin restricción de cercanía) y luego las horas del
 * período (mismo día o hasta maxDaysAfter días calendario después de la tardanza,
 * permitiendo cruces de mes y año).
 * No reutiliza horas ya compensadas ni permite saldos negativos.
 *
 * @param {Array} tardanzaDays - [{ date, lateMinutes }] días con tardanza > 0 (mes actual)
 * @param {Array} compensableDays - [{ date, overtimeMinutes }] días con HE > 0 (mes actual)
 * @param {Array} prevMonthDays - [{ date, overtimeMinutes }] días con HE > 0 (mes anterior)
 * @param {number} maxDaysAfter - máx. días después de la tardanza (default 30)
 * @returns {Object} { assignments, totalCompensated }
 */
export const computeCrossDayCompensationWithPrevMonth = (tardanzaDays, compensableDays, prevMonthDays, maxDaysAfter = COMPENSATION_MATCH_WINDOW_DAYS) => {
  const tDays = [...tardanzaDays]
    .filter(d => d.lateMinutes > 0)
    .sort((a, b) => a.date.localeCompare(b.date));

  // Mapa de HE del mes anterior (se consumen primero)
  const prevMap = new Map();
  for (const d of prevMonthDays) {
    if (d.overtimeMinutes > 0) {
      prevMap.set(d.date, { date: d.date, available: d.overtimeMinutes, used: 0 });
    }
  }

  // Mapa de HE del mes actual
  const compMap = new Map();
  for (const d of compensableDays) {
    if (d.overtimeMinutes > 0) {
      compMap.set(d.date, { date: d.date, available: d.overtimeMinutes, used: 0 });
    }
  }

  const assignments = [];

  for (const tDay of tDays) {
    let remaining = tDay.lateMinutes;
    const tDate = new Date(tDay.date + "T00:00:00");
    const tYM = tDay.date.slice(0, 7);

    const prevEnd = new Date(tDate.getFullYear(), tDate.getMonth(), 0);
    const prevStart = new Date(prevEnd);
    prevStart.setDate(prevStart.getDate() - 5);

    // Fase 1: Consumir HE de los últimos seis días del mes anterior.
    const prevEligible = [...prevMap.values()]
      .filter(c => {
        const date = new Date(c.date + "T00:00:00");
        return c.available - c.used > 0 && date >= prevStart && date <= prevEnd;
      })
      .sort((a, b) => a.date.localeCompare(b.date));

    for (const comp of prevEligible) {
      if (remaining <= 0) break;
      const avail = comp.available - comp.used;
      if (avail <= 0) continue;
      const use = Math.min(remaining, avail);
      assignments.push({ tardanzaDate: tDay.date, compensableDate: comp.date, minutes: use });
      comp.used += use;
      remaining -= use;
    }

    // Fase 2: Consumir HE del período (mismo día o hasta maxDaysAfter días después).
    // Sin restricción de mismo mes: el cruce de mes/año se permite dentro de la ventana.
    if (remaining > 0) {
      const eligible = [...compMap.values()]
        .filter(c => {
          if (c.available - c.used <= 0) return false;
          return isWithinCompensationWindow(tDay.date, c.date, maxDaysAfter);
        })
        .sort((a, b) => a.date.localeCompare(b.date));

      for (const comp of eligible) {
        if (remaining <= 0) break;
        const avail = comp.available - comp.used;
        if (avail <= 0) continue;
        const use = Math.min(remaining, avail);
        assignments.push({ tardanzaDate: tDay.date, compensableDate: comp.date, minutes: use });
        comp.used += use;
        remaining -= use;
      }
    }
  }

  const totalCompensated = assignments.reduce((s, a) => s + a.minutes, 0);
  return { assignments, totalCompensated };
};

export const computeScheduledHoursForPeriod = (schedule, startDateStr, endDateStr) => {
  if (!schedule) return 0;
  const start = new Date(startDateStr + "T00:00:00");
  const end = new Date(endDateStr + "T00:00:00");
  let total = 0;
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    total += computeScheduledHoursFromSchedule(schedule, d);
  }
  return total;
};

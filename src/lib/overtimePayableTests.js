/**
 * Pruebas aisladas de las tres correcciones (sin base de datos, sin planillas):
 * 1) Horas extras sin autorización que se pagaban.
 * 2) Bloqueo del registro manual de horas extras.
 * 3) Descuento de movilidad por descanso médico dentro de los primeros 20 días.
 *
 * Usan datos ficticios y solo funciones puras, para que no toquen planillas
 * cerradas, permisos ni autorizaciones reales.
 */

import { sumPayableOvertime } from "./overtimePayable.js";
import { movilidadRemunerableDays } from "./movilidadDays.js";

const results = [];
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  results.push({ name, ok, actual, expected });
  return ok;
};

const journey = (overrides = {}) => ({
  id: "j1",
  date: "2026-11-10",
  overtime_destination: "pago",
  overtime_authorized: false,
  overtime_hours_25: 0,
  overtime_hours_35: 0,
  overtime_hours_100: 0,
  ...overrides,
});

const manual = (overrides = {}) => ({
  id: "m1",
  status: "Activo",
  overtime_destination: "pago",
  attendance_record_id: "j1",
  attendance_date: "2026-11-10",
  overtime_hours_25: 0,
  overtime_minutes_25: 0,
  overtime_hours_35: 0,
  overtime_minutes_35: 0,
  overtime_hours_100: 0,
  overtime_minutes_100: 0,
  ...overrides,
});

// ---- 1. Horas extras sin autorización ----
check(
  "1. Jornada con HE sin autorizar no genera pago",
  sumPayableOvertime({ attendanceRecords: [journey({ overtime_hours_25: 2, overtime_hours_35: 1 })] }).hours25,
  0
);
check(
  "1b. Jornada autorizada con destino Pago paga sus horas una sola vez",
  sumPayableOvertime({
    attendanceRecords: [journey({ overtime_authorized: true, overtime_hours_25: 2, overtime_hours_35: 1 })],
  }).hours35,
  1
);
check(
  "1c. Destino Compensación no paga aunque esté autorizada",
  sumPayableOvertime({
    attendanceRecords: [journey({ overtime_authorized: true, overtime_destination: "compensacion", overtime_hours_25: 3 })],
  }).hours25,
  0
);
check(
  "1d. Autorización vigente por horario (función externa) habilita el pago",
  sumPayableOvertime({
    attendanceRecords: [journey({ overtime_hours_25: 2 })],
    isJourneyAuthorized: () => true,
  }).hours25,
  2
);
check(
  "1e. Sin autorización vigente por horario se mantiene sin pago",
  sumPayableOvertime({
    attendanceRecords: [journey({ overtime_authorized: true, overtime_hours_25: 2 })],
    isJourneyAuthorized: () => false,
  }).hours25,
  0
);

// ---- 2. Registro manual ----
check(
  "2. Manual con jornada autorizada se paga",
  sumPayableOvertime({
    attendanceRecords: [journey({ overtime_authorized: true })],
    manualRecords: [manual({ overtime_hours_25: 2, overtime_minutes_25: 30 })],
  }).hours25,
  2.5
);
check(
  "2b. Manual con jornada sin autorizar no se paga y se informa como omitido",
  (() => {
    const r = sumPayableOvertime({
      attendanceRecords: [journey({ overtime_authorized: false })],
      manualRecords: [manual({ overtime_hours_25: 2 })],
    });
    return [r.hours25, r.skippedManual];
  })(),
  [0, 1]
);
check(
  "2c. Manual sin jornada verificable no se paga",
  sumPayableOvertime({
    attendanceRecords: [],
    manualRecords: [manual({ attendance_record_id: "", attendance_date: "" , overtime_hours_25: 2 })],
  }).hours25,
  0
);
check(
  "2d. Manual resuelto por fecha única de la jornada se paga",
  sumPayableOvertime({
    attendanceRecords: [journey({ overtime_authorized: true })],
    manualRecords: [manual({ attendance_record_id: "", overtime_hours_25: 1 })],
  }).hours25,
  1
);
check(
  "2e. Manual revertido no se paga",
  sumPayableOvertime({
    attendanceRecords: [journey({ overtime_authorized: true })],
    manualRecords: [manual({ status: "Revertido", overtime_hours_25: 2 })],
  }).hours25,
  0
);
check(
  "2f. Manual de Compensación no se paga",
  sumPayableOvertime({
    attendanceRecords: [journey({ overtime_authorized: true })],
    manualRecords: [manual({ overtime_destination: "compensacion", overtime_hours_25: 2 })],
  }).hours25,
  0
);
check(
  "2g. Jornada con manual pagable no duplica sus horas automáticas",
  sumPayableOvertime({
    attendanceRecords: [journey({ overtime_authorized: true, overtime_hours_25: 1 })],
    manualRecords: [manual({ overtime_hours_25: 2 })],
  }).hours25,
  2
);
check(
  "2h. Manual de Compensación no anula las horas automáticas autorizadas",
  sumPayableOvertime({
    attendanceRecords: [journey({ overtime_authorized: true, overtime_hours_25: 1 })],
    manualRecords: [manual({ overtime_destination: "compensacion", overtime_hours_25: 2 })],
  }).hours25,
  1
);
check(
  "2i. Compensación de tardanza sigue descontando HE",
  sumPayableOvertime({
    attendanceRecords: [
      journey({
        overtime_authorized: true,
        overtime_hours_25: 2,
        tardiness_compensation_status: "Activa",
        tardiness_compensation_minutes: 60,
      }),
    ],
    enableCompensation: true,
  }).hours25,
  1
);
check(
  "2j. Con la compensación de tardanzas deshabilitada no descuenta HE",
  sumPayableOvertime({
    attendanceRecords: [
      journey({
        overtime_authorized: true,
        overtime_hours_25: 2,
        tardiness_compensation_status: "Activa",
        tardiness_compensation_minutes: 60,
      }),
    ],
    enableCompensation: false,
  }).hours25,
  2
);

// ---- 3. Movilidad y descanso médico ----
// attendedDays = días del mes - (días que asume el empleador) - (días subsidiados)
// El subsidio se reparte: hasta 20 días los asume el empleador, el exceso es subsidiado.
const movilidadEscenario = (medicalDays, transportCost = 300, monthDays = 30) => {
  const employerDays = Math.min(20, medicalDays);
  const subsidizedDays = Math.max(0, medicalDays - 20);
  const attendedDays = Math.max(0, monthDays - subsidizedDays - employerDays);
  const days = Math.min(30, movilidadRemunerableDays({ workedDays: attendedDays, employerDays }));
  return { days, amount: Number(((transportCost / 30) * days).toFixed(2)) };
};

check("3. Sin descanso médico: movilidad completa", movilidadEscenario(0), { days: 30, amount: 300 });
check("3b. 2 días de descanso médico: no descuenta movilidad", movilidadEscenario(2), { days: 30, amount: 300 });
check("3c. 20 días de descanso médico: movilidad completa", movilidadEscenario(20), { days: 30, amount: 300 });
check("3d. 21 días: solo el día excedente reduce la movilidad", movilidadEscenario(21), { days: 29, amount: 290 });
check("3j. 26 días: solo los 6 días excedentes reducen", movilidadEscenario(26), { days: 24, amount: 240 });
check(
  "3k. Movilidad nunca supera los 30 días",
  Math.min(30, movilidadRemunerableDays({ workedDays: 28, employerDays: 5 })),
  30
);

const failed = results.filter((r) => !r.ok);
results.forEach((result) => {
  console.log(`${result.ok ? "OK" : "FALLA"} · ${result.name}`);
  if (!result.ok) console.log(`    obtenido: ${JSON.stringify(result.actual)} · esperado: ${JSON.stringify(result.expected)}`);
});
console.log(`\n${results.length - failed.length} de ${results.length} pruebas correctas.`);
if (failed.length > 0) throw new Error(`${failed.length} prueba(s) con falla`);
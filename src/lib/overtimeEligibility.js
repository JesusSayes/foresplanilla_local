import { localClient } from "@/api/localClient";

export const OVERTIME_ELIGIBILITY_PATH = "/api/payroll/payslips/overtime-eligibility";

/**
 * Consulta en el backend local qué jornadas están autorizadas para pagar horas extras.
 * La decisión de autorización NO se resuelve en el frontend ni con el SDK de Base44.
 * Si la consulta falla o la respuesta es inválida, lanza un error para que el cálculo
 * se cancele: nunca se continúa con datos anteriores.
 */
export async function fetchOvertimeEligibility({ employeeIds, dateFrom, dateTo }) {
  let response;
  try {
    response = await localClient.post(OVERTIME_ELIGIBILITY_PATH, {
      employee_ids: employeeIds,
      date_from: dateFrom,
      date_to: dateTo,
    });
  } catch (error) {
    const detail = error?.data?.error || error?.data?.message || error?.message || "sin detalle del backend local";
    throw new Error(`No se pudo validar la elegibilidad de horas extras en el backend local (${OVERTIME_ELIGIBILITY_PATH}): ${detail}. Se canceló el cálculo.`);
  }

  const recordIds = response?.attendance_record_ids;
  if (!Array.isArray(recordIds) || recordIds.some((id) => typeof id !== "string" || id.trim() === "")) {
    throw new Error(`La validación de horas extras del backend local devolvió una respuesta inválida: se esperaba "attendance_record_ids" como lista de IDs de jornadas. Se canceló el cálculo.`);
  }
  return new Set(recordIds);
}
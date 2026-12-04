// Días que remuneran la movilidad del período.
//
// REGLA DE RR. HH. (descanso médico)
// - Los primeros 20 días de descanso médico del año calendario los asume el
//   empleador: no reducen la movilidad.
// - Solo los días que exceden ese límite (los subsidiados, código PLAME 21) pueden
//   generar reducción de movilidad.
//
// El importe diario sale siempre del costo de movilidad del trabajador
// (transport_cost) o del concepto configurado: aquí solo se resuelve el número de
// días que corresponde remunerar.

export const movilidadRemunerableDays = ({ workedDays, employerDays = 0 }) => {
  const worked = Math.max(0, Number(workedDays) || 0);
  const employer = Math.max(0, Number(employerDays) || 0);
  return worked + employer;
};
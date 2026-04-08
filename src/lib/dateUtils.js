/**
 * Utilidades de fecha para zona horaria de Lima, Perú (America/Lima, UTC-5)
 * Todas las fechas del sistema se manejan en esta zona horaria.
 */
import { format } from "date-fns";
import { es } from "date-fns/locale";

const LIMA_TZ = "America/Lima";
const LIMA_OFFSET = "-05:00";

/**
 * Retorna la fecha actual en Lima como string "yyyy-MM-dd"
 */
export function todayLima() {
  return new Date().toLocaleDateString("en-CA", { timeZone: LIMA_TZ });
}

/**
 * Retorna la hora actual en Lima como string "HH:mm"
 */
export function nowTimeLima() {
  return new Date().toLocaleTimeString("es-PE", {
    timeZone: LIMA_TZ,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/**
 * Normaliza cualquier formato de fecha a Date en zona Lima
 * Soporta:
 * yyyy-MM-dd
 * yyyy-MM-ddTHH:mm:ss.sssZ
 * dd/MM/yyyy
 * Date
 * timestamp
 * ISO
 */
export function parseDateLima(value) {
  if (!value) return null;

  try {
    // Handle objects with year/month/day properties
    if (typeof value === "object" && value !== null && !(value instanceof Date)) {
      if (value.year && value.month && value.day) {
        return new Date(value.year, value.month - 1, value.day);
      }
      const d = new Date(value);
      return isNaN(d.getTime()) ? null : d;
    }

    // ya es Date
    if (value instanceof Date) {
      return isNaN(value.getTime()) ? null : value;
    }

    // timestamp
    if (typeof value === "number") {
      const d = new Date(value);
      return isNaN(d.getTime()) ? null : d;
    }

    if (typeof value === "string") {

      const clean = value.trim();
      if (!clean) return null;

      // yyyy-MM-dd
      if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
        return new Date(`${clean}T12:00:00${LIMA_OFFSET}`);
      }

      // dd/MM/yyyy
      if (/^\d{2}\/\d{2}\/\d{4}$/.test(clean)) {
        const [d, m, y] = clean.split("/");
        return new Date(`${y}-${m}-${d}T12:00:00${LIMA_OFFSET}`);
      }

      // dd-MM-yyyy
      if (/^\d{2}-\d{2}-\d{4}$/.test(clean)) {
        const [d, m, y] = clean.split("-");
        return new Date(`${y}-${m}-${d}T12:00:00${LIMA_OFFSET}`);
      }

      // yyyy/MM/dd
      if (/^\d{4}\/\d{2}\/\d{2}$/.test(clean)) {
        const [y, m, d] = clean.split("/");
        return new Date(`${y}-${m}-${d}T12:00:00${LIMA_OFFSET}`);
      }

      // ISO completo (2026-02-01T00:00:00.000Z)
      if (clean.includes("T")) {
        const iso = new Date(clean);
        return isNaN(iso.getTime()) ? null : iso;
      }

      // formato SQL (2026-02-01 00:00:00)
      if (/^\d{4}-\d{2}-\d{2} /.test(clean)) {
        const sql = new Date(clean.replace(" ", "T"));
        return isNaN(sql.getTime()) ? null : sql;
      }

      // fallback
      const normal = new Date(clean);
      return isNaN(normal.getTime()) ? null : normal;
    }

    return null;

  } catch (error) {
    console.error("parseDateLima error:", value);
    return null;
  }
}

/**
 * Formatea una fecha Lima
 */
export function formatDateLima(
  dateStr,
  options = { day: "2-digit", month: "short", year: "numeric" }
) {
  const date = parseDateLima(dateStr);
  if (!date) return "";
  return date.toLocaleDateString("es-PE", {
    timeZone: LIMA_TZ,
    ...options,
  });
}

/**
 * Formatea fecha y hora en Lima
 */
export function formatDateTimeLima(
  dateOrStr,
  options = {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }
) {
  const date = parseDateLima(dateOrStr);
  if (!date) return "";

  return date.toLocaleString("es-PE", {
    timeZone: LIMA_TZ,
    ...options,
  });
}

/**
 * Convierte Date a "yyyy-MM-dd" en Lima
 */
export function dateToStringLima(date) {
  const d = parseDateLima(date);
  if (!d) return "";

  return d.toLocaleDateString("en-CA", {
    timeZone: LIMA_TZ,
  });
}

/**
 * Fecha de hoy como Date en Lima
 */
export function todayDateLima() {
  return parseDateLima(todayLima());
}

/**
 * Comparación segura de fechas
 */
export function isDateBefore(date1, date2) {
  const d1 = dateToStringLima(date1);
  const d2 = dateToStringLima(date2);

  if (!d1 || !d2) return false;

  return d1 <= d2;
}

/**
 * Retorna yyyy-MM-dd seguro
 */
export function safeDateString(value) {
  return dateToStringLima(value) || "";
}

/**
 * Valida si una fecha es válida
 */
export function isValidDate(value) {
  return !!parseDateLima(value);
}

/**
 * Retorna el año de una fecha
 */
export function getYearLima(value) {
  const d = parseDateLima(value);
  return d ? d.getFullYear() : null;
}

/**
 * Retorna el mes
 */
export function getMonthLima(value) {
  const d = parseDateLima(value);
  return d ? d.getMonth() + 1 : null;
}

/**
 * Retorna el día
 */
export function getDayLima(value) {
  const d = parseDateLima(value);
  return d ? d.getDate() : null;
}

/**
 * Formateo seguro compatible con date-fns format()
 * Evita Invalid time value en toda la aplicación
 */

export function formatSafe(value, formatStr = "dd/MM/yyyy") {

  const date = parseDateLima(value);

  if (!date) return (typeof value === 'string' || typeof value === 'number') ? String(value) : "-";

  try {
    return format(date, formatStr, { locale: es });
  } catch (error) {
    console.warn("formatSafe error:", value);
    return (typeof value === 'string' || typeof value === 'number') ? String(value) : "-";
  }
}

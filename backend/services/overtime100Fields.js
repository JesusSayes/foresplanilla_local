// Compatibilidad con columnas manuales sin modificar el esquema ni regenerar Prisma.
const tables = new Set(['attendance_record', 'payslip']);
const assertTable = table => { if (!tables.has(table)) throw new Error('Tabla de HE inválida'); };

export function stripOvertime100(data) {
  const { overtime_hours_100, ...rest } = data;
  if (overtime_hours_100 !== undefined && (typeof overtime_hours_100 !== 'number' ||
      !Number.isFinite(overtime_hours_100) || overtime_hours_100 < 0)) {
    throw Object.assign(new Error('Las HE al 100% deben ser un número no negativo'), { status: 400 });
  }
  return rest;
}

export async function withOvertime100(db, table, records) {
  assertTable(table);
  if (!records.length) return records;
  const rows = await db.$queryRawUnsafe(`SELECT id,
    COALESCE((to_jsonb(r)->>'overtime_hours_100')::numeric, 0) AS overtime_hours_100
    FROM public.${table} r WHERE id = ANY($1::text[])`, records.map(r => r.id));
  const byId = new Map(rows.map(r => [r.id, Number(r.overtime_hours_100)]));
  return records.map(r => ({ ...r, overtime_hours_100: table === 'attendance_record' &&
    (r.status === 'Vacaciones' || /^Vacaciones aprobadas/.test(r.notes || '')) ? 0 : byId.get(r.id) || 0 }));
}

export async function saveOvertime100(db, table, record, data) {
  assertTable(table);
  stripOvertime100(data);
  if (data.overtime_hours_100 === undefined) return record;
  const hours = table === 'attendance_record' && (record.status === 'Vacaciones' ||
    (record.status === 'Justificado' && /^Vacaciones aprobadas/.test(record.notes || '')))
    ? 0 : data.overtime_hours_100;
  await db.$executeRawUnsafe(`UPDATE public.${table} SET overtime_hours_100 = $2 WHERE id = $1`,
    record.id, hours);
  return { ...record, overtime_hours_100: hours };
}

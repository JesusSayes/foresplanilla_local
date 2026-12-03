import { loanConceptOptions, resolveConceptForFunction, validateConceptDeclaration } from '../../src/lib/payrollConceptCatalog.js';

export const associationFields = ['disbursement_concept_id', 'installment_concept_id', 'purchase_concept_id'];
const columns = {
  loantype: Object.fromEntries(associationFields.map(key => [key, 'text'])),
  payroll_concept: { concept_function: 'text', is_active: 'boolean', affects_pension_base: 'boolean' },
};
export const invalidConcept = message => Object.assign(new Error(message), { status: 409 });

export function splitConceptMetadata(table, body) {
  const data = { ...body }, metadata = {};
  for (const field of Object.keys(columns[table])) {
    if (Object.hasOwn(data, field)) {
      metadata[field] = data[field] === '' ? null : data[field];
      delete data[field];
    }
  }
  return { data, metadata };
}

export async function enrichConceptMetadata(db, table, value) {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  if (!list.length) return value;
  const rows = await db.$queryRawUnsafe(`SELECT id, ${Object.keys(columns[table]).join(', ')} FROM public.${table} WHERE id = ANY($1::text[])`, list.map(row => row.id));
  const byId = new Map(rows.map(row => [row.id, row]));
  const result = list.map(row => ({ ...row, ...byId.get(row.id) }));
  return Array.isArray(value) ? result : result[0];
}

export async function saveConceptMetadata(db, table, id, metadata) {
  const entries = Object.entries(metadata).filter(([key]) => Object.hasOwn(columns[table], key));
  if (!entries.length) return;
  await db.$executeRawUnsafe(`UPDATE public.${table} SET ${entries.map(([key], i) => `${key} = $${i + 2}::${columns[table][key]}`).join(', ')} WHERE id = $1`, id, ...entries.map(([, value]) => value));
}

export async function readConceptCatalog(db) {
  return enrichConceptMetadata(db, 'payroll_concept', await db.payroll_concept.findMany());
}

export async function validateAssociations(db, patch) {
  if (!associationFields.some(key => patch[key])) return;
  const catalog = await readConceptCatalog(db);
  for (const [index, field] of associationFields.entries()) {
    if (!patch[field]) continue;
    const fn = ['prestamo_entrega', 'prestamo_cuota', 'compra_cuota'][index];
    const { error } = resolveConceptForFunction(catalog, patch[field], fn);
    if (error) throw invalidConcept(error);
    if (!loanConceptOptions(catalog, fn).some(concept => concept.id === patch[field])) {
      throw invalidConcept('Seleccione un concepto general de préstamos con la función correspondiente en Conceptos de Planilla.');
    }
  }
}

export async function validateCatalogChange(db, concept, excludeId) {
  const { errors } = validateConceptDeclaration(concept, await readConceptCatalog(db), { excludeId });
  if (errors.length) throw invalidConcept(errors.join(' '));
}

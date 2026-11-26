import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { validateConceptDeclaration, resolveConceptForFunction } from '../../src/lib/payrollConceptCatalog.js';
import { splitConceptMetadata, saveConceptMetadata, enrichConceptMetadata, validateAssociations } from '../services/loanConceptMetadata.js';

const capital = { id: 'capital', concept_code: '1010', concept_name: 'Financiamiento personal', description: 'Capital entregado', concept_type: 'Ingreso', concept_function: 'prestamo_entrega', is_active: true };

test('códigos libres, descripción obligatoria y asignaciones compatibles', () => {
  assert.deepEqual(validateConceptDeclaration(capital).errors, []);
  assert.ok(validateConceptDeclaration({ ...capital, concept_name: '', description: '' }).errors.length);
  assert.ok(validateConceptDeclaration(capital, [{ ...capital, id: 'other', concept_name: 'Otro ingreso' }]).errors.length);
  assert.deepEqual(validateConceptDeclaration({ ...capital, employee_id: 'worker' }, [{ ...capital, id: 'other', employee_id: 'general' }]).errors, []);
  assert.equal(resolveConceptForFunction([capital], 'capital', 'prestamo_entrega').concept.concept_code, '1010');
  assert.ok(resolveConceptForFunction([{ ...capital, is_active: false }], 'capital', 'prestamo_entrega').error);
  assert.ok(resolveConceptForFunction([capital], 'capital', 'prestamo_cuota').error);
  assert.ok(resolveConceptForFunction([], '', 'prestamo_entrega').error);
});

test('campos nuevos se separan de Prisma y se guardan con parámetros', async () => {
  const calls = [];
  const db = { async $executeRawUnsafe(...args) { calls.push(args); }, async $queryRawUnsafe() { return [capital]; },
    payroll_concept: { async findMany() { return [capital]; } } };
  const { data, metadata } = splitConceptMetadata('payroll_concept', { ...capital, affects_pension_base: false });
  assert.equal(Object.hasOwn(data, 'concept_function'), false);
  assert.equal(Object.hasOwn(data, 'affects_pension_base'), false);
  await saveConceptMetadata(db, 'payroll_concept', capital.id, metadata);
  assert.ok(calls[0][0].includes('concept_function = $2::text'));
  assert.equal(calls[0][2], 'prestamo_entrega');
  assert.equal((await enrichConceptMetadata(db, 'payroll_concept', data)).concept_function, 'prestamo_entrega');
  await validateAssociations(db, { disbursement_concept_id: capital.id });
  await assert.rejects(validateAssociations(db, { installment_concept_id: capital.id }), { status: 409 });
  const type = splitConceptMetadata('loantype', { name: 'Personal', disbursement_concept_id: capital.id });
  assert.deepEqual(type.data, { name: 'Personal' });
  await saveConceptMetadata(db, 'loantype', 'type1', type.metadata);
  assert.equal(calls[1][2], capital.id);
});

function loadSource(url) {
  const module = { exports: {} };
  new Function('require', 'module', 'exports', transformSync(readFileSync(url, 'utf8'), { format: 'cjs' }).code)(name => {
    const target = name.startsWith('@/') ? new URL(`../../src/${name.slice(2)}.js`, import.meta.url) : new URL(name, url);
    return loadSource(target);
  }, module, module.exports);
  return module.exports;
}

test('motor incluye capital una vez y conserva base previsional, cuotas y snapshot del catálogo', async () => {
  const { PayrollCalculator } = loadSource(new URL('../../src/components/payroll/PayrollCalculator.jsx', import.meta.url));
  const { buildCapitalIncomeConcepts, buildLoanConceptsForEmployee } = loadSource(new URL('../../src/lib/loanPayrollConcepts.js', import.meta.url));
  const employee = { id: 'e1', first_name: 'A', last_name: 'B', base_salary: 2100, pension_system: 'ONP' };
  const base = [{ concept_name: 'Remuneración Básica', concept_type: 'Ingreso', concept_category: 'Remuneración Base', amount: 2100, is_recurring: true }];
  const run = concepts => new PayrollCalculator(employee, 11, 2026, 'Mensual').calculatePayroll(concepts, {}, 1130, {});
  const before = await run(base);
  const extra = buildCapitalIncomeConcepts({ employeeId: 'e1', entries: [{ concept_id: 'capital', concept_code: '1010', concept_name: capital.concept_name, amount: 3000 }] });
  const after = await run([...base, ...extra]);
  assert.equal(after.totals.totalIncome - before.totals.totalIncome, 3000);
  assert.equal(after.totals.netPay - before.totals.netPay, 3000);
  assert.equal(after.totals.totalDeductions, before.totals.totalDeductions);
  const row = after.summary.breakdown.incomes.items.find(i => i.concept_function === 'prestamo_entrega');
  assert.equal(row.concept_id, 'capital');
  assert.equal(row.concept_code, '1010');
  const missing = buildLoanConceptsForEmployee({ employeeId: 'e1', installments: [{ amount: 100 }] });
  assert.equal(missing.concepts.length, 0);
  assert.equal(missing.issues.length, 1);
});

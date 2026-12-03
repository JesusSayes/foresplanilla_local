import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { loanConceptOptions, validateConceptDeclaration, resolveConceptForFunction } from '../../src/lib/payrollConceptCatalog.js';
import { splitConceptMetadata, saveConceptMetadata, enrichConceptMetadata, validateAssociations } from '../services/loanConceptMetadata.js';

const capital = { id: 'capital', concept_code: '1010', concept_name: 'Financiamiento personal', description: 'Capital entregado', concept_type: 'Ingreso', concept_function: 'prestamo_entrega', is_active: true };
const sharedDeduction = { id: 'cuota', employee_id: 'general', concept_code: '0706', concept_name: 'Préstamo por compra de puerta', concept_type: 'Descuento', concept_function: 'prestamo_cuota', is_active: true };

test('selector excluye asignaciones personales, pensiones y conceptos incompatibles', () => {
  const catalog = [capital, sharedDeduction,
    ...['ONP', 'AFP - Seguro', 'AFP - Comisión'].flatMap((concept_name, i) => [
      { id: `pension-general-${i}`, employee_id: 'general', concept_type: 'Descuento', concept_code: '0607', concept_name },
      ...['e1', 'e2', 'e3'].map(employee_id => ({ id: `${i}-${employee_id}`, employee_id, concept_name, concept_type: 'Descuento' })),
    ]),
    { ...sharedDeduction, id: 'personal', employee_id: 'e1' },
    { ...sharedDeduction, id: 'inactive', is_active: false },
    { ...sharedDeduction, id: 'wrong-function', concept_function: 'descuento' },
    { ...sharedDeduction, id: 'no-code', concept_code: '' },
    { ...sharedDeduction, id: 'legacy', concept_function: '', system_logic_type: 'loan_installment' },
    { ...sharedDeduction, id: 'category', concept_function: '', concept_category: 'Préstamos' },
  ];
  for (const fn of ['prestamo_cuota', 'compra_cuota']) {
    assert.deepEqual(loanConceptOptions(catalog, fn).map(c => c.id), ['cuota', 'legacy', 'category']);
  }
  assert.deepEqual(loanConceptOptions(catalog, 'prestamo_entrega').map(c => c.id), ['capital']);
});

test('backend admite el mismo descuento para dinero y compra, y rechaza AFP/ONP y asignaciones personales', async () => {
  for (const concept_function of ['prestamo_cuota', 'compra_cuota']) {
    const concept = { ...sharedDeduction, concept_function };
    const catalog = [concept,
      { ...concept, id: 'personal', employee_id: 'e1' },
      { ...concept, id: 'pension', concept_name: 'ONP', concept_function: '' },
      { ...concept, id: 'other', concept_function: '', concept_name: 'Otro descuento' },
    ];
    const db = { payroll_concept: { async findMany() { return catalog; } }, async $queryRawUnsafe() { return catalog; } };
    await validateAssociations(db, { installment_concept_id: concept.id, purchase_concept_id: concept.id });
    for (const id of ['personal', 'pension', 'other']) {
      await assert.rejects(validateAssociations(db, { installment_concept_id: id }), { status: 409 });
      await assert.rejects(validateAssociations(db, { purchase_concept_id: id }), { status: 409 });
    }
    assert.ok(resolveConceptForFunction(catalog, 'pension', 'prestamo_cuota').error);
  }
});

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

test('0706 compartido descuenta cada cuota una vez y conserva el origen en el detalle', async () => {
  const { PayrollCalculator } = loadSource(new URL('../../src/components/payroll/PayrollCalculator.jsx', import.meta.url));
  const { buildLoanConceptsForEmployee } = loadSource(new URL('../../src/lib/loanPayrollConcepts.js', import.meta.url));
  const installments = [
    { amount: 100, debt_origin: 'Desembolso de dinero', installment_concept_id: 'cuota' },
    { amount: 50, debt_origin: 'Compra de bien o servicio', purchase_concept_id: 'cuota' },
  ];
  for (const concept_function of ['prestamo_cuota', 'compra_cuota']) {
    const plan = buildLoanConceptsForEmployee({ employeeId: 'e1', installments, catalog: [{ ...sharedDeduction, concept_function }] });
    assert.deepEqual(plan.issues, []);
    const result = await new PayrollCalculator({ id: 'e1', base_salary: 2000, pension_system: 'Ninguno' }, 11, 2026, 'Mensual').calculatePayroll([
      { concept_name: 'Remuneración Básica', concept_type: 'Ingreso', amount: 2000, is_recurring: true },
      ...plan.concepts,
    ], {}, 1130, { loan_installments: plan.installmentsForCalc });
    assert.equal(result.totals.totalDeductions, 150);
    assert.equal(result.totals.netPay, 1850);
    const rows = result.summary.breakdown.deductions.items;
    assert.deepEqual(rows.map(r => [r.concept_code, r.concept_function, r.amount]), [
      ['0706', 'prestamo_cuota', 100], ['0706', 'compra_cuota', 50],
    ]);
    assert.equal(result.summary.breakdown.incomes.items.some(r => r.concept_function === 'prestamo_entrega'), false);
  }
});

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

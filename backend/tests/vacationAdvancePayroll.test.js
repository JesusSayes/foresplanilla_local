import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAutoSourcesByEmployee, buildAutoSourceIncomeConcepts, buildAutoSourceSummary } from '../../src/lib/vacationAdvancePayroll.js';
import { applyVacationAdvances, releaseVacationAdvances, guardVacationAdvanceUpdate } from '../services/vacationAdvancePayroll.js';
import { validateSupplement } from '../services/payrollSupplements.js';

const concept = { id: 'c', employee_id: 'general', concept_function: 'adelanto_gratificacion', concept_type: 'Ingreso', concept_code: '1002', concept_name: 'Adelanto', is_active: true, applies_to_payroll_types: ['Mensual'] };
const advance = { id: 'a', employee_id: 'e', amount: 150, status: 'Pendiente', payment_period_month: 12, payment_period_year: 2026, payment_payroll_type: 'Mensual', gratification_period: 'Julio', gratification_year: 2027 };
const context = { month: 12, year: 2026, payrollType: 'Mensual', catalog: [concept], adelantos: [advance] };
const entries = buildAutoSourcesByEmployee(context).byEmployee.e;
const slip = { id: 'p', employee_id: 'e', month: 12, year: 2026, payroll_type: 'Mensual', status: 'Calculada', calculation_summary: { vacation_advance: buildAutoSourceSummary(entries) } };
const database = (record = advance) => {
  const writes = [];
  return { writes, payroll_concept: { findMany: async () => [concept] },
    $queryRawUnsafe: async sql => sql.includes('payroll_concept') ? [concept] : sql.includes('adelantogratificacion') ? [record] : [],
    $executeRawUnsafe: async (...args) => { writes.push(args); return 1; } };
};

test('pago independiente de gratificación, sin quincenal ni duplicados', () => {
  assert.equal(entries[0].amount, 150);
  assert.deepEqual(buildAutoSourcesByEmployee({ ...context, month: 7 }).byEmployee, {});
  assert.deepEqual(buildAutoSourcesByEmployee({ ...context, payrollType: 'Quincenal' }).byEmployee, {});
  assert.deepEqual(buildAutoSourcesByEmployee({ ...context, adelantos: [{ ...advance, status: 'Revertido' }] }).byEmployee, {});
  assert.deepEqual(buildAutoSourcesByEmployee({ ...context, adelantos: [{ ...advance, applied_to_payslip_id: 'old' }], payslips: [{ ...slip, id: 'old', month: 11 }] }).byEmployee, {});
  assert.equal(buildAutoSourceIncomeConcepts({ employeeId: 'e', entries })[0].affects_pension_base, false);
  assert.equal(buildAutoSourcesByEmployee({ ...context, catalog: [{ ...concept, applies_to_payroll_types: ['Adicional'] }] }).issues.length, 1);
});

test('backend valida importe, dueño, período y duplicados antes de asociar', async () => {
  const db = database();
  await applyVacationAdvances(db, [slip]);
  assert.equal(db.writes.length, 1);
  for (const patch of [{ amount: 151 }, { applied_to_payslip_id: 'other' }, { employee_id: 'other' }, { payment_period_month: 11 }, { status: 'Revertido' }]) {
    const invalid = database({ ...advance, ...patch });
    await assert.rejects(applyVacationAdvances(invalid, [slip]), { status: 409 });
    assert.equal(invalid.writes.length, 0);
  }
  await assert.rejects(applyVacationAdvances(database(), [slip, slip]), { status: 409 });
});

test('libera calculadas y protege boletas cerradas y modificaciones directas', async () => {
  const db = database({ ...advance, applied_to_payslip_id: 'p' });
  await releaseVacationAdvances(db, [slip]);
  assert.equal(db.writes.length, 2);
  await assert.rejects(releaseVacationAdvances(db, [{ ...slip, status: 'Pagada' }]), { status: 409 });
  assert.throws(() => guardVacationAdvanceUpdate(slip, { month: 11 }), { status: 409 });
  assert.throws(() => guardVacationAdvanceUpdate(slip, { calculation_summary: {} }), { status: 409 });
  assert.doesNotThrow(() => guardVacationAdvanceUpdate(slip, { status: 'Aprobada' }));
});

test('API acepta y valida nuevos campos sin cambiar Prisma', () => {
  assert.equal(validateSupplement('AdelantoGratificacion', { payment_period_month: 12, payment_period_year: 2026, payment_payroll_type: 'Adicional' }).payment_period_month, 12);
  for (const patch of [{ payment_period_month: 13 }, { payment_period_year: 1 }, { payment_payroll_type: 'Quincenal' }]) assert.throws(() => validateSupplement('AdelantoGratificacion', patch), { status: 400 });
});

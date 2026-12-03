import test from 'node:test';
import assert from 'node:assert/strict';
import { applyLoanInstallments, revertLoanInstallments } from '../services/loanPayroll.js';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import * as payrollConceptCatalog from '../../src/lib/payrollConceptCatalog.js';
import * as loanDisbursement from '../../src/lib/loanDisbursement.js';
import * as payrollUtils from '../../src/lib/payrollUtils.js';

const module = { exports: {} };
new Function('require', 'module', 'exports', transformSync(readFileSync(new URL('../../src/lib/loanPayroll.js', import.meta.url), 'utf8'), { format: 'cjs' }).code)(
  name => { assert.equal(name, '@/lib/payrollUtils'); return payrollUtils; }, module, module.exports,
);
const { buildInstallmentsByEmployee, sumLoanDeduction } = module.exports;

const matches = (row, where = {}) => Object.entries(where).every(([k, v]) =>
  v && typeof v === 'object' && 'in' in v ? v.in.includes(row[k]) : row[k] === v);
function setup() {
  const loans = [{ id: 'l1', employee_id: 'e1', status: 'Activo', is_deleted: false, total_installments: 1 }];
  const installments = [{ id: 'i1', loan_id: 'l1', month: 10, year: 2026, status: 'Pendiente', amount: '33.34' }];
  const model = rows => ({
    findMany: async ({ where } = {}) => rows.filter(r => matches(r, where)).map(r => ({ ...r })),
    findUnique: async ({ where }) => rows.find(r => matches(r, where)),
    count: async ({ where }) => rows.filter(r => matches(r, where)).length,
    update: async ({ where, data }) => Object.assign(rows.find(r => matches(r, where)), data),
    updateMany: async ({ where, data }) => {
      const selected = rows.filter(r => matches(r, where));
      selected.forEach(r => Object.assign(r, data));
      return { count: selected.length };
    },
  });
  return { loans, installments, db: { loan: model(loans), loaninstallment: model(installments) } };
}
const payslip = { id: 'p1', employee_id: 'e1', month: 10, year: 2026, payroll_type: 'Mensual', loan_deduction: 33.34 };

test('aplica centavos, marca préstamo pagado y permite regenerar la última cuota', async () => {
  const { db, loans, installments } = setup();
  await applyLoanInstallments(db, [payslip]);
  assert.equal(installments[0].payslip_id, 'p1');
  assert.equal(installments[0].status, 'Aplicado');
  assert.equal(loans[0].status, 'Pagado');
  assert.equal(loans[0].installments_paid, 1);
  assert.equal(buildInstallmentsByEmployee(installments, loans).e1.length, 1);
  await revertLoanInstallments(db, ['p1']);
  assert.equal(loans[0].status, 'Activo');
  assert.equal(loans[0].installments_paid, 0);
  await applyLoanInstallments(db, [{ ...payslip, id: 'p2' }]);
  assert.equal(installments[0].payslip_id, 'p2');
});
test('rechaza descuento duplicado y montos desactualizados antes de aplicar cuotas', async () => {
  const { db, installments } = setup();
  await assert.rejects(applyLoanInstallments(db, [{ ...payslip, loan_deduction: 30 }]), { status: 409 });
  assert.equal(installments[0].status, 'Pendiente');
  await applyLoanInstallments(db, [payslip]);
  await assert.rejects(applyLoanInstallments(db, [{ ...payslip, id: 'p2' }]), { status: 409 });
});
test('eliminar boleta no reactiva préstamo eliminado ni cancelado', async () => {
  for (const deleted of [true, false]) {
    const { db, loans, installments } = setup();
    await applyLoanInstallments(db, [payslip]);
    loans[0].is_deleted = deleted;
    loans[0].status = 'Cancelado';
    await revertLoanInstallments(db, ['p1']);
    assert.equal(installments[0].status, deleted ? 'Omitido' : 'Pendiente');
    assert.equal(installments[0].payslip_id, null);
    assert.equal(loans[0].status, 'Cancelado');
  }
});
test('no aplica cuotas de otros períodos, empleados ni planillas quincenales', async () => {
  for (const patch of [{ month: 11 }, { employee_id: 'e2' }]) {
    const { db, installments } = setup();
    await assert.rejects(applyLoanInstallments(db, [{ ...payslip, ...patch }]), { status: 409 });
    assert.equal(installments[0].status, 'Pendiente');
  }
  const { db, installments } = setup();
  await applyLoanInstallments(db, [{ ...payslip, payroll_type: 'Quincenal' }]);
  assert.equal(installments[0].status, 'Pendiente');
});
test('agrupación excluye préstamos eliminados, cancelados y cuotas omitidas', () => {
  const { loans, installments } = setup();
  assert.deepEqual(buildInstallmentsByEmployee(installments, loans, 'Adicional'), {});
  assert.deepEqual(buildInstallmentsByEmployee(installments, [{ ...loans[0], is_deleted: true }]), {});
  assert.deepEqual(buildInstallmentsByEmployee(installments, [{ ...loans[0], status: 'Cancelado' }]), {});
  assert.deepEqual(buildInstallmentsByEmployee([{ ...installments[0], status: 'Omitido' }], loans), {});
  assert.equal(sumLoanDeduction([{ system_logic_type: 'loan_installment', calculated_amount: '33.34' }]), 33.34);
});


test('cuotas de compras y préstamos se separan sin perder el total aplicado', () => {
  const conceptsModule = { exports: {} };
  new Function('require', 'module', 'exports', transformSync(readFileSync(new URL('../../src/lib/loanPayrollConcepts.js', import.meta.url), 'utf8'), { format: 'cjs' }).code)(
    name => ({ '@/lib/payrollUtils': payrollUtils, '@/lib/loanPayroll': module.exports, '@/lib/loanDisbursement': loanDisbursement, '@/lib/payrollConceptCatalog': payrollConceptCatalog }[name]),
    conceptsModule, conceptsModule.exports,
  );
  const installments = [{ amount: 100, debt_origin: 'Desembolso de dinero', installment_concept_id: 'cuota' }, { amount: 50, debt_origin: 'Compra de bien o servicio', purchase_concept_id: 'compra' }];
  for (const hasConfiguredLoanConcept of [false, true]) {
    const plan = conceptsModule.exports.buildLoanConceptsForEmployee({ employeeId: 'e1', installments, catalog: [
      { id: 'cuota', concept_code: '0706', concept_name: 'Descuento cuota', concept_type: 'Descuento' },
      { id: 'compra', concept_code: '0705', concept_name: 'Descuento compra', concept_type: 'Descuento' },
    ] });
    assert.deepEqual(plan.installmentsForCalc, [installments[0]]);
    const purchase = plan.concepts.find(c => c.concept_id === 'compra');
    assert.equal(purchase.amount, 50);
    assert.equal(purchase.concept_code, '0705');
    assert.equal(sumLoanDeduction([{ system_logic_type: 'loan_installment', calculated_amount: 100 }, { ...purchase, calculated_amount: purchase.amount }]), 150);
    assert.equal(plan.concepts.filter(c => c.concept_code === '0706').length, 1);
  }
});

test('backend valida el concepto de cuota antes de aplicar el descuento', async () => {
  for (const disabled of [false, true]) {
    const { db, loans, installments } = setup();
    loans[0].installment_concept_id = 'cuota';
    const concept = { id: 'cuota', concept_type: 'Descuento', concept_name: 'Cuota configurada', concept_code: '0706', is_active: !disabled };
    db.payroll_concept = { async findMany() { return [concept]; } };
    db.$queryRawUnsafe = async sql => sql.includes('public.payroll_concept') ? [concept] : loans;
    const p = { ...payslip, calculation_summary: { breakdown: { deductions: { items: [
      { concept_id: 'cuota', concept_function: 'prestamo_cuota', concept_code: '0706', name: 'Cuota configurada', amount: 33.34 },
    ] } } } };
    if (disabled) {
      await assert.rejects(applyLoanInstallments(db, [p]), { status: 409 });
      assert.equal(installments[0].status, 'Pendiente');
    } else {
      await applyLoanInstallments(db, [p]);
      assert.equal(installments[0].status, 'Aplicado');
    }
  }
});

test('backend aplica y revierte dinero y compra con el mismo concepto 0706', async () => {
  const { db, loans, installments } = setup();
  loans[0].installment_concept_id = 'cuota';
  loans.push({ ...loans[0], id: 'l2', debt_origin: 'Compra de bien o servicio', purchase_concept_id: 'cuota' });
  installments.push({ ...installments[0], id: 'i2', loan_id: 'l2', amount: '50.00' });
  const concept = { id: 'cuota', concept_type: 'Descuento', concept_name: 'Préstamo por compra de puerta', concept_code: '0706', concept_function: 'prestamo_cuota' };
  db.payroll_concept = { async findMany() { return [concept]; } };
  db.$queryRawUnsafe = async sql => sql.includes('public.payroll_concept') ? [concept] : loans;
  const p = { ...payslip, loan_deduction: 83.34, calculation_summary: { breakdown: { deductions: { items: [
    { concept_id: 'cuota', concept_function: 'prestamo_cuota', concept_code: '0706', name: concept.concept_name, amount: 33.34 },
    { concept_id: 'cuota', concept_function: 'compra_cuota', concept_code: '0706', name: concept.concept_name, amount: 50 },
  ] } } } };
  await applyLoanInstallments(db, [p]);
  assert.ok(installments.every(i => i.status === 'Aplicado' && i.payslip_id === p.id));
  assert.ok(loans.every(l => l.status === 'Pagado'));
  await revertLoanInstallments(db, [p.id]);
  assert.ok(installments.every(i => i.status === 'Pendiente' && i.payslip_id === null));
  assert.ok(loans.every(l => l.status === 'Activo'));
});

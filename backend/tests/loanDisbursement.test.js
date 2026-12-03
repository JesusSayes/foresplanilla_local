import test from 'node:test';
import assert from 'node:assert/strict';
import prisma from '../config/prisma.js';
import { bulkCreate } from '../controllers/payroll/payslipController.js';
import { create as createLoan, update as updateLoan } from '../controllers/payroll/loanController.js';
import {
  applyLoanDisbursements, releaseLoanDisbursements, guardDisbursementUpdate,
  splitLoanDisbursement, validateLoanDisbursement, exposePayslipDisbursement, syncConfirmedDisbursement,
} from '../services/loanDisbursement.js';
import { serializeLoanData } from '../utils/loanData.js';
import {
  buildDisbursementEntry, buildDisbursementSummary, buildDisbursementsByEmployee,
  payslipTotalToDeliver, payslipInformativeDisbursement, payslipPendingBalance,
} from '../../src/lib/loanDisbursement.js';

const capitalConcept = { id: 'capital', concept_code: '1006', concept_name: 'PRÉSTAMO', description: 'Capital de préstamo', concept_type: 'Ingreso', concept_function: 'prestamo_entrega', is_active: true };
const loan = { id: 'l1', employee_id: 'e1', status: 'Activo', amount: '1200.00',
  total_installments: 6, monthly_amount: '200', start_date: new Date('2026-12-01'),
  disbursement_date: '2026-11-25', disbursement_method: 'Por planilla',
  disbursement_confirmed: false, disbursement_payslip_id: null };
const slip = (l = loan, id = 'p1') => ({ id, employee_id: l.employee_id, month: 11, year: 2026,
  payroll_type: 'Mensual', status: 'Calculada', net_pay: 800, total_income: 1000,
  loan_deduction: 0, loan_disbursement: l.disbursement_method === 'Por planilla' && !l.disbursement_confirmed ? Number(l.amount) : 0,
  calculation_summary: { other: 'preserve', loan_disbursement: buildDisbursementSummary([buildDisbursementEntry(l)]) } });
const response = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });

function database(initialLoans = [loan]) {
  const state = { loans: structuredClone(initialLoans), payslips: [] }, queries = [];
  const db = {
    async $queryRawUnsafe(sql, ...params) {
      queries.push({ sql, params });
      if (sql.includes('to_jsonb(r)')) return state.payslips.filter(p => params[0].includes(p.id));
      if (sql.includes('public.payroll_concept')) return [structuredClone(capitalConcept)];
      if (sql.includes('public.payslip')) return structuredClone(state.payslips.filter(p => p.id === params[0]));
      assert.ok(sql.includes('public.loan'));
      if (sql.includes('disbursement_payslip_id = ANY')) return structuredClone(state.loans.filter(l => params[0].includes(l.disbursement_payslip_id)));
      return structuredClone(state.loans.filter(l => Array.isArray(params[0]) ? params[0].includes(l.id) : l.id === params[0]));
    },
    async $executeRawUnsafe(sql, ...params) {
      queries.push({ sql, params });
      if (sql.includes('SET overtime_hours_100')) {
        state.payslips.find(p => p.id === params[0]).overtime_hours_100 = params[1];
      } else if (sql.includes('UPDATE public.payslip')) {
        if (sql.includes('calculation_summary = $2')) Object.assign(state.payslips.find(p => p.id === params[0]), { calculation_summary: JSON.parse(params[1]), disbursement_paid_amount: params[2], pending_payment_amount: params[3] });
        else Object.assign(state.payslips.find(p => p.id === params[0]), { loan_disbursement: params[1], calculation_summary: JSON.parse(params[2]), disbursement_paid_amount: params[3], pending_payment_amount: params[4] });
      } else if (sql.includes('disbursement_payslip_id = NULL')) {
        state.loans.filter(l => params[0].includes(l.disbursement_payslip_id)).forEach(l => { l.disbursement_payslip_id = null; });
      } else if (sql.includes('disbursement_payslip_id = $2')) {
        state.loans.find(l => l.id === params[0]).disbursement_payslip_id = params[1];
      } else {
        const l = state.loans.find(l => l.id === params[0]);
        for (const m of sql.matchAll(/(disbursement_\w+) = \$(\d+)/g)) l[m[1]] = params[Number(m[2]) - 1];
      }
      return 1;
    },
    payslip: {
      async createMany({ data }) {
        data.forEach(p => { assert.equal(Object.hasOwn(p, 'loan_disbursement'), false); });
        state.payslips.push(...structuredClone(data));
      },
      async findMany({ where } = {}) {
        return structuredClone(state.payslips.filter(p => where?.id ? where.id.in.includes(p.id) : true));
      },
      async deleteMany({ where }) { state.payslips = state.payslips.filter(p => !where.id.in.includes(p.id)); },
    },
    payroll_concept: { async findMany() { return [structuredClone(capitalConcept)]; } },
    loaninstallment: { async findMany() { return []; }, async count() { return 0; } },
    loan: {
      async create({ data }) {
        assert.ok(!Object.keys(data).some(k => k.startsWith('disbursement_')));
        state.loans.push(structuredClone(data));
        return structuredClone(data);
      },
      async findUnique({ where }) { return structuredClone(state.loans.find(l => l.id === where.id)); },
      async update({ where, data }) {
        assert.ok(!Object.keys(data).some(k => k.startsWith('disbursement_')));
        return Object.assign(state.loans.find(l => l.id === where.id), data);
      },
    },
  };
  const transaction = async (fn, options) => {
    assert.equal(options.isolationLevel, 'Serializable');
    const backup = structuredClone(state);
    try { return await fn(db); } catch (e) { Object.assign(state, backup); throw e; }
  };
  return { db, state, queries, transaction };
}

test('capital del mes independiente de cuotas; solo mensual; omite históricos incompletos', () => {
  const args = { loans: [{ ...loan, disbursement_concept_id: 'capital' }], catalog: [capitalConcept], month: 11, year: 2026, payrollType: 'Mensual' };
  assert.equal(buildDisbursementsByEmployee(args).byEmployee.e1[0].amount, 1200);
  for (const change of [{ month: 12 }, { payrollType: 'Quincenal' }, { payrollType: 'Adicional' },
    { loans: [{ ...loan, disbursement_date: null }] }, { loans: [{ ...loan, status: 'Cancelado' }] },
    { loans: [{ ...loan, is_deleted: true }] }]) {
    assert.deepEqual(buildDisbursementsByEmployee({ ...args, ...change }), { byEmployee: {}, issues: [] });
  }
  assert.equal(payslipTotalToDeliver(slip()), 2000);
  assert.equal(slip().total_income, 1000);
});

test('snapshot permanece al cambiar el maestro y coincide el importe expuesto', () => {
  const p = slip();
  assert.equal(exposePayslipDisbursement(p).loan_disbursement, 1200);
  assert.equal(payslipTotalToDeliver({ ...p, loan_disbursement: 999 }), 2000);
  assert.equal(exposePayslipDisbursement({ net_pay: 800 }).loan_disbursement, 0);
  const l = { ...loan, amount: 50, status: 'Pagado' };
  assert.equal(payslipTotalToDeliver(p), 2000);
  assert.equal(l.amount, 50);
});

test('asociación única bloqueada; segundo intento no duplica ni altera el capital', async () => {
  const { db, state, queries } = database();
  const p = slip(); state.payslips.push(p);
  await applyLoanDisbursements(db, [p]);
  assert.equal(state.loans[0].disbursement_payslip_id, 'p1');
  assert.equal(state.loans[0].disbursement_confirmed, false);
  assert.ok(queries.some(q => q.sql.includes('ORDER BY id FOR UPDATE')));
  await assert.rejects(applyLoanDisbursements(db, [slip(loan, 'p2')]), { status: 409 });
  await applyLoanDisbursements(db, [p]);
  assert.equal(state.payslips[0].loan_disbursement, 1200);
});

for (const patch of [{ employee_id: 'other' }, { month: 12 }, { payroll_type: 'Quincenal' }, { loan_disbursement: 10 }]) {
  test(`rechaza boleta incompatible ${JSON.stringify(patch)}`, async () => {
    const { db } = database();
    await assert.rejects(applyLoanDisbursements(db, [{ ...slip(), ...patch }]), { status: 409 });
  });
}

test('rechaza montos manipulados, ids duplicados y capital sin detalle', async () => {
  const { db } = database();
  for (const mutate of [p => { p.calculation_summary.loan_disbursement.items[0].amount = 20; },
    p => { p.calculation_summary.loan_disbursement.items.push(p.calculation_summary.loan_disbursement.items[0]); },
    p => { p.calculation_summary = {}; }]) {
    const p = slip(); mutate(p);
    await assert.rejects(applyLoanDisbursements(db, [p]), { status: 409 });
  }
});

test('entrega externa confirmada solo informa y liberarla no revierte la entrega', async () => {
  const external = { ...loan, disbursement_method: 'Entregado fuera de planilla', disbursement_confirmed: true, disbursement_confirmed_date: '2026-11-25' };
  const { db, state } = database([external]);
  const p = slip(external); state.payslips.push(p);
  await applyLoanDisbursements(db, [p]);
  assert.equal(payslipTotalToDeliver(p), 800);
  assert.equal(payslipInformativeDisbursement(p), 1200);
  await releaseLoanDisbursements(db, [p]);
  assert.equal(state.loans[0].disbursement_payslip_id, null);
  assert.equal(state.loans[0].disbursement_confirmed, true);
});

test('boleta calculada se libera para regenerar, nunca una pagada, firmada o entrega confirmada', async () => {
  const { db, state } = database(); const p = slip(); state.payslips.push(p);
  await applyLoanDisbursements(db, [p]);
  for (const change of [{ status: 'Pagada' }, { status: 'Aprobada' }, { digital_signature_url: 'signed' }]) {
    await assert.rejects(releaseLoanDisbursements(db, [{ ...p, ...change }]), { status: 409 });
  }
  state.loans[0].disbursement_confirmed = true;
  await assert.rejects(releaseLoanDisbursements(db, [p]), { status: 409 });
  state.loans[0].disbursement_confirmed = false;
  await releaseLoanDisbursements(db, [p]);
  const next = slip(loan, 'p2'); state.payslips.push(next);
  await applyLoanDisbursements(db, [next]);
  assert.equal(state.loans[0].disbursement_payslip_id, 'p2');
});

test('ediciones protegen importe, snapshot, identidad y asociaciones internas', () => {
  const current = { ...loan, disbursement_payslip_id: 'p1' };
  assert.throws(() => validateLoanDisbursement(current, { amount: 2000 }, {}), { status: 409 });
  assert.throws(() => validateLoanDisbursement(current, { is_deleted: true }, {}), { status: 409 });
  assert.throws(() => splitLoanDisbursement({ disbursement_payslip_id: '' }), { status: 409 });
  validateLoanDisbursement(current, { notes: 'ok' }, {});
  assert.throws(() => validateLoanDisbursement(null, {}, { disbursement_date: '2026-02-30', disbursement_method: 'Por planilla' }, true));
  assert.throws(() => validateLoanDisbursement(loan, {}, { disbursement_confirmed: true }));
  for (const patch of [{ employee_id: 'other' }, { loan_disbursement: 10 }, { calculation_summary: {} }]) {
    assert.throws(() => guardDisbursementUpdate(slip(), patch), { status: 409 });
  }
  guardDisbursementUpdate(slip(), { status: 'Aprobada' });
  assert.throws(() => guardDisbursementUpdate({ ...slip(), status: 'Pagada' }, { status: 'Calculada' }));
});

test('bulk local: persistencia y rollback completo ante préstamo usado por otra boleta', async t => {
  const mem = database();
  t.mock.method(prisma, '$transaction', mem.transaction);
  t.mock.method(prisma, '$queryRawUnsafe', mem.db.$queryRawUnsafe);
  const oldPayslip = prisma.payslip; prisma.payslip = mem.db.payslip;
  t.after(() => { prisma.payslip = oldPayslip; });
  const req = { accessibleEmployeeIds: ['e1'], query: {}, body: [slip()] };
  const res = response(); await bulkCreate(req, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data[0].loan_disbursement, 1200);
  const previous = structuredClone(mem.state);
  const duplicate = response(); await bulkCreate(req, duplicate);
  assert.equal(duplicate.statusCode, 409);
  assert.deepEqual(mem.state, previous);
  const replaced = response(); await bulkCreate({ ...req, query: { replace: 'true' } }, replaced);
  assert.equal(replaced.statusCode, 200);
  assert.equal(mem.state.payslips.length, 1);
  assert.equal(mem.state.loans[0].disbursement_payslip_id, mem.state.payslips[0].id);
});

test('crear/editar préstamo guarda campos nuevos sin enviarlos a Prisma y sin regenerar cuotas', async t => {
  const mem = database([]);
  t.mock.method(prisma, '$transaction', mem.transaction);
  t.mock.method(prisma, '$queryRawUnsafe', mem.db.$queryRawUnsafe);
  const oldLoan = prisma.loan; prisma.loan = mem.db.loan;
  t.after(() => { prisma.loan = oldLoan; });
  const body = { employee_id: 'e1', amount: 1200, total_installments: 6, monthly_amount: 200, start_date: '2026-12-01',
    disbursement_date: '2026-11-25', disbursement_method: 'Por planilla', disbursement_confirmed: false, disbursement_confirmed_date: '' };
  const res = response(); await createLoan({ body, accessibleEmployeeIds: ['e1'] }, res);
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.disbursement_date, '2026-11-25');
  const updated = response(); await updateLoan({ params: { id: res.body.id }, body: { disbursement_date: '2026-11-26' }, accessibleEmployeeIds: ['e1'] }, updated);
  assert.equal(updated.statusCode, 200);
  assert.equal(updated.body.disbursement_date, '2026-11-26');
  assert.equal(updated.body.monthly_amount, 200);
  assert.equal(serializeLoanData({ disbursement_date: new Date('2026-11-25') }).disbursement_date, '2026-11-25');
});


test('capital de 3000 confirmado en octubre se informa sin pagar de nuevo ni anticipar cuotas de noviembre', async () => {
  const confirmed = { ...loan, amount: 3000, disbursement_date: '2026-10-01',
    start_date: '2026-11-01', disbursement_confirmed: true, disbursement_confirmed_date: '2026-10-01' };
  const args = { loans: [confirmed], payslips: [], month: 10, year: 2026, payrollType: 'Mensual' };
  const items = [buildDisbursementEntry(confirmed)];
  assert.equal(items.length, 1);
  assert.equal(items[0].amount, 3000);
  assert.equal(items[0].includes_in_payment, false);
  const p = { ...slip(confirmed), month: 10, net_pay: 1024.24, calculation_summary: { loan_disbursement: buildDisbursementSummary(items) } };
  const { db, state } = database([confirmed]); state.payslips.push(p);
  await applyLoanDisbursements(db, [p]);
  assert.equal(payslipInformativeDisbursement(p), 3000);
  assert.equal(payslipTotalToDeliver(p), 1024.24);
  assert.equal(exposePayslipDisbursement(p).loan_disbursement, 0);
  assert.equal(p.loan_deduction, 0);
  const forged = structuredClone(p);
  forged.calculation_summary.loan_disbursement.items[0].includes_in_payment = true;
  forged.loan_disbursement = 3000;
  await assert.rejects(applyLoanDisbursements(db, [forged]), { status: 409 });
  await releaseLoanDisbursements(db, [p]);
  assert.equal(state.loans[0].disbursement_confirmed, true);
  assert.equal(state.loans[0].disbursement_payslip_id, null);
  await applyLoanDisbursements(db, [p]);
  assert.equal(payslipTotalToDeliver(p), 1024.24);
  assert.deepEqual(buildDisbursementsByEmployee({ ...args, month: 11 }), { byEmployee: {}, issues: [] });
});


test('compras sin entrega: valida sustento, separa campos de Prisma y no genera ingreso', async () => {
  const purchase = { ...loan, debt_origin: 'Compra de bien o servicio', debt_concept: 'Puerta',
    supporting_document: 'B002-128', disbursement_date: null, disbursement_method: null };
  const { disbursement_payslip_id, ...input } = purchase;
  const { data, patch } = splitLoanDisbursement(input);
  // Las asociaciones internas no se reciben del cliente.
  assert.equal(data.debt_origin, undefined);
  validateLoanDisbursement(null, data, patch, true);
  assert.deepEqual(buildDisbursementsByEmployee({ loans: [purchase], month: 11, year: 2026, payrollType: 'Mensual' }), { byEmployee: {}, issues: [] });
  assert.throws(() => validateLoanDisbursement(purchase, {}, { supporting_document: '' }), { status: 409 });
  assert.throws(() => validateLoanDisbursement(purchase, {}, { disbursement_medium: 'Transferencia' }), { status: 409 });
  const { db } = database([purchase]);
  await assert.rejects(applyLoanDisbursements(db, [slip(purchase)]), { status: 409 });
});

test('transferencia confirmada informa una sola vez y protege sus datos', async () => {
  const transfer = { ...loan, debt_origin: 'Desembolso de dinero', disbursement_method: null,
    disbursement_medium: 'Transferencia', disbursement_entity: 'BCP', disbursement_reference: 'OP-123',
    disbursement_confirmed: true, disbursement_confirmed_date: '2026-11-25' };
  validateLoanDisbursement(null, transfer, {}, true);
  const args = { loans: [{ ...transfer, disbursement_concept_id: 'capital' }], catalog: [capitalConcept], month: 11, year: 2026, payrollType: 'Mensual' };
  assert.equal(buildDisbursementsByEmployee(args).byEmployee.e1[0].included_in_net, true);
  assert.equal(buildDisbursementsByEmployee({ ...args, loans: [{ ...args.loans[0], disbursement_confirmed: false }] }).byEmployee.e1[0].confirmed, false);
  const { db, state } = database([transfer]);
  const p = slip(transfer); state.payslips.push(p);
  await applyLoanDisbursements(db, [p]);
  assert.equal(payslipTotalToDeliver(p), 800);
  assert.equal(payslipInformativeDisbursement(p), 1200);
  await assert.rejects(applyLoanDisbursements(db, [slip(transfer, 'p2')]), { status: 409 });
  for (const patch of [{ debt_origin: 'Compra de bien o servicio' }, { disbursement_medium: 'Cheque' }, { disbursement_reference: 'other' }]) {
    assert.throws(() => validateLoanDisbursement(transfer, {}, patch), { status: 409 });
  }
});


function modernSlip(l) {
  const entry = buildDisbursementEntry(l, capitalConcept);
  const paid = l.disbursement_confirmed ? Number(l.amount) : 0;
  return { ...slip(l), total_income: 2223 + Number(l.amount), total_deductions: 1198.76,
    net_pay: 1024.24 + Number(l.amount), loan_disbursement: Number(l.amount),
    disbursement_paid_amount: paid, pending_payment_amount: 1024.24 + Number(l.amount) - paid,
    calculation_summary: {
      loan_disbursement: buildDisbursementSummary([entry], { includedInNet: true, paidAmount: paid }),
      breakdown: { incomes: { items: [{ name: 'Remuneración y asignación', amount: 2223 },
        { concept_id: 'capital', concept_code: '1006', concept_function: 'prestamo_entrega', name: 'PRÉSTAMO', amount: Number(l.amount) }] } },
    } };
}

test('capital dentro del neto: 4024.24 documental y 1024.24 pendiente; regeneración sin duplicar', async () => {
  const l = { ...loan, amount: 3000, disbursement_concept_id: 'capital', disbursement_confirmed: true };
  const { db, state } = database([l]);
  const p = modernSlip(l); state.payslips.push(p);
  await applyLoanDisbursements(db, [p]);
  assert.equal(payslipTotalToDeliver(p), 4024.24);
  assert.equal(payslipPendingBalance(p), 1024.24);
  assert.equal(exposePayslipDisbursement(p).loan_disbursement, 3000);
  await assert.rejects(applyLoanDisbursements(db, [{ ...p, id: 'p2' }]), { status: 409 });
  await releaseLoanDisbursements(db, [p]);
  await applyLoanDisbursements(db, [p]);
  assert.equal(payslipPendingBalance(p), 1024.24);
  for (const mutate of [
    p => { p.pending_payment_amount = 4024.24; },
    p => { p.total_income += 3000; },
    p => { p.calculation_summary.breakdown.incomes.items.push(p.calculation_summary.breakdown.incomes.items[1]); },
    p => { p.calculation_summary.loan_disbursement.items[0].concept_code = '1008'; },
  ]) {
    const forged = structuredClone(p); mutate(forged);
    await assert.rejects(applyLoanDisbursements(db, [forged]), { status: 409 });
  }
});

test('confirmación posterior cambia el saldo sin alterar el neto ni el concepto guardado', async () => {
  const l = { ...loan, amount: 3000, disbursement_concept_id: 'capital' };
  const { db, state } = database([l]); const p = modernSlip(l); state.payslips.push(p);
  await applyLoanDisbursements(db, [p]);
  assert.equal(payslipPendingBalance(p), 4024.24);
  await syncConfirmedDisbursement(db, state.loans[0], { disbursement_confirmed: true });
  assert.equal(state.payslips[0].net_pay, 4024.24);
  assert.equal(payslipPendingBalance(state.payslips[0]), 1024.24);
  assert.equal(state.payslips[0].calculation_summary.loan_disbursement.items[0].concept_code, '1006');
});

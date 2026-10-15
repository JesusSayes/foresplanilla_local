import test from 'node:test';
import assert from 'node:assert/strict';
import prisma from '../config/prisma.js';
import { validateOvertimePaymentPolicy } from '../services/overtimePaymentPolicy.js';
import { overtimeBalance, setDistribution, approveDistributedCompensation, withOvertimeDistribution, validateDistributedRecordChange } from '../services/overtimeDistribution.js';
import { create, bulkCreate, update, bulkUpdate } from '../controllers/payroll/payslipController.js';
import { put } from '../controllers/attendance/overtimeDistributionController.js';

const record = { id: 'r1', employee_id: 'e1', date: new Date('2026-10-15'), overtime_hours_25: 2, overtime_hours_35: 1, late_minutes: 10 };
const allocation = { attendance_record_id: 'r1', payment_minutes_25: 60, payment_minutes_35: 0, reason: 'Una hora a pago', payslip_id: null };
const payslip = { id: 'p1', employee_id: 'e1', month: 10, year: 2026, payroll_type: 'Mensual', overtime_hours: 1, overtime_hours_25: 1, overtime_hours_35: 0, overtime_pay: 20, status: 'Calculada' };
const response = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });
const req = body => ({ body, params: { id: 'p1' }, query: {}, user: { email: 'test@example.com' }, accessibleEmployeeIds: ['e1'] });
function database(overrides = {}) {
  const state = { record: structuredClone(record), distribution: structuredClone(allocation), pending: [], manual: [], vacation: null,
    incident: { id: 'i1', employee_id: 'e1', attendance_record_id: 'r1', incident_type: 'Compensación de Tardanza', status: 'Pendiente', hours_to_adjust: 2, late_minutes_to_adjust: 10 },
    previous: payslip, saved: null, writes: [], ...overrides };
  const db = {
    $queryRawUnsafe: async (sql, ...params) => {
      if (sql.startsWith('SELECT')) return state.distribution ? [state.distribution] : [];
      if (sql.startsWith('INSERT')) { state.distribution = { ...allocation, payment_minutes_25: params[1], payment_minutes_35: params[2] }; return [state.distribution]; }
      state.writes.push({ sql, params }); return [];
    },
    attendance_record: {
      findUnique: async () => state.record,
      findMany: async () => [state.record],
      update: async ({ data }) => { Object.assign(state.record, data); return state.record; },
    },
    attendance_incident: {
      findMany: async () => state.pending,
      findUnique: async () => state.incident,
      update: async ({ data }) => { Object.assign(state.incident, data); return state.incident; },
    },
    vacation_request: { findFirst: async () => state.vacation },
    payroll_config: { findFirst: async () => ({ enable_tardiness_compensation: true }) },
    horasextrasmanual: { findMany: async () => state.manual },
    payslip: {
      findFirst: async () => state.saved,
      findUnique: async () => state.previous,
      findMany: async () => [state.previous],
      create: async ({ data }) => { state.writes.push(data); return data; },
      createMany: async ({ data }) => { state.writes.push(...data); return { count: data.length }; },
      update: async ({ data }) => { state.writes.push(data); return { ...state.previous, ...data }; },
      deleteMany: async () => { state.writes.push('delete'); },
    },
  };
  return { db, state };
}
function attach(t, db) {
  const old = prisma.payslip; prisma.payslip = db.payslip; t.after(() => { prisma.payslip = old; });
  t.mock.method(prisma, '$transaction', async fn => fn(db));
}

test('una jornada puede pagar 60 minutos y reservar 120 para compensación', () => {
  assert.equal(overtimeBalance(record, allocation).compensation_available_minutes, 120);
  assert.equal(overtimeBalance(record, allocation, 30).compensation_available_minutes, 90);
});

test('configurar distribución conserva asistencia y no depende del empleado', async () => {
  const { db, state } = database({ distribution: null });
  const result = await setDistribution(db, record, { payment_minutes_25: 60, payment_minutes_35: 0, reason: 'Autorización parcial' }, 'rrhh');
  assert.equal(result.payment_minutes_25, 60); assert.equal(result.compensation_available_minutes, 120);
  assert.deepEqual(state.record, record);
});

for (const body of [
  { payment_minutes_25: -1, payment_minutes_35: 0, reason: 'X' },
  { payment_minutes_25: 1.5, payment_minutes_35: 0, reason: 'X' },
  { payment_minutes_25: 60, payment_minutes_35: 0, reason: '' },
  { payment_minutes_25: 60, payment_minutes_35: 0, reason: 'X', employee_id: 'e2' },
]) test(`rechaza distribución inválida ${JSON.stringify(body)}`, async () => {
  const { db } = database(); await assert.rejects(setDistribution(db, record, body, 'rrhh'), { status: 400 });
});

for (const overrides of [
  { pending: [{ hours_to_adjust: 2.5 }] },
  { vacation: { id: 'v1' } },
  { saved: { id: 'p1' } },
  { distribution: { ...allocation, payslip_id: 'p1' } },
]) test(`impide distribuir saldo comprometido ${JSON.stringify(overrides)}`, async () => {
  const { db } = database(overrides);
  await assert.rejects(setDistribution(db, record, { payment_minutes_25: 60, payment_minutes_35: 0, reason: 'X' }, 'rrhh'), { status: 409 });
});

test('aprobación descuenta compensación una vez sin consumir minutos de pago', async () => {
  const { db, state } = database();
  const result = await approveDistributedCompensation(db, 'i1', { status: 'Aprobada' });
  assert.equal(result.attendance_updated, true); assert.equal(state.record.overtime_hours_25, 1);
  assert.equal(state.record.overtime_hours_35, 0); assert.equal(state.record.late_minutes, 0);
  await approveDistributedCompensation(db, 'i1', { status: 'Aprobada' });
  assert.equal(state.record.overtime_hours_25, 1);
});

test('no aprueba compensación que invada horas de pago', async () => {
  const { db, state } = database(); state.incident.hours_to_adjust = 3;
  await assert.rejects(approveDistributedCompensation(db, 'i1', { status: 'Aprobada' }), { status: 409 });
  assert.deepEqual(state.record, record); assert.equal(state.incident.status, 'Pendiente');
});

test('API de distribución respeta alcance de empleados', async t => {
  const { db, state } = database(); attach(t, db); const request = req({}); request.params.id = 'r1'; request.accessibleEmployeeIds = ['other'];
  const res = response(); await put(request, res); assert.equal(res.statusCode, 403); assert.equal(state.writes.length, 0);
});

test('la lectura entrega horas pagables sin alterar las horas registradas', async () => {
  const { db } = database(); const [result] = await withOvertimeDistribution(db, [record]);
  assert.equal(result.overtime_payment_hours_25, 1); assert.equal(result.overtime_hours_25, 2);
});

for (const [name, handler, body] of [
  ['crear', create, { ...payslip, overtime_hours: 3, overtime_hours_25: 2, overtime_hours_35: 1 }],
  ['crear lote', bulkCreate, [{ ...payslip, overtime_hours: 3, overtime_hours_25: 2, overtime_hours_35: 1 }]],
  ['aprobar', update, { status: 'Aprobada' }],
  ['aprobar lote', bulkUpdate, [{ id: 'p1', status: 'Aprobada' }]],
]) test(`${name}: bloquea pago que excede distribución antes de escribir`, async t => {
  const { db, state } = database({ previous: { ...payslip, overtime_hours: 3, overtime_hours_25: 2, overtime_hours_35: 1 } });
  attach(t, db); const request = req(body); request.query.replace = 'true';
  const res = response(); await handler(request, res); assert.equal(res.statusCode, 409); assert.deepEqual(state.writes, []);
});

test('permite la hora de pago y vincula la autorización a la boleta', async () => {
  const { db, state } = database(); await validateOvertimePaymentPolicy(db, [payslip]);
  assert.equal(state.writes.length, 1); assert.deepEqual(state.writes[0].params, ['p1', 'r1']);
});

test('rechaza reutilizar la jornada en otra boleta', async () => {
  const { db } = database({ distribution: { ...allocation, payslip_id: 'other' } });
  await assert.rejects(validateOvertimePaymentPolicy(db, [payslip]), { status: 409 });
});

test('permite reemplazo explícito de la misma planilla, no otro tipo', async () => {
  const { db } = database({ distribution: { ...allocation, payslip_id: 'old' } });
  await validateOvertimePaymentPolicy(db, [payslip], { replaceExisting: true });
  await assert.rejects(validateOvertimePaymentPolicy(db, [{ ...payslip, payroll_type: 'Adicional' }], { replaceExisting: true }), { status: 409 });
});

test('la jornada sin distribución conserva el comportamiento anterior', async () => {
  const { db, state } = database({ distribution: null });
  await validateOvertimePaymentPolicy(db, [{ ...payslip, overtime_hours: 3 }]); assert.equal(state.writes.length, 0);
});

test('si cambia la asistencia y ya no alcanza el saldo, exige revisar la distribución', async () => {
  const { db } = database({ record: { ...record, overtime_hours_25: 0 } });
  await assert.rejects(validateOvertimePaymentPolicy(db, [payslip]), { status: 409 });
});

test('las HE manuales activas permanecen separadas del saldo de asistencia', async () => {
  const { db } = database({ manual: [{ overtime_hours_25: 1 }] });
  await validateOvertimePaymentPolicy(db, [{ ...payslip, overtime_hours: 2, overtime_hours_25: 2 }]);
});

test('no acepta ingresos de HE en el resumen con horas pagables cero', async () => {
  const { db } = database();
  await assert.rejects(validateOvertimePaymentPolicy(db, [{ ...payslip, overtime_hours: 0, overtime_hours_25: 0, overtime_pay: 0,
    calculation_summary: { breakdown: { incomes: { items: [{ name: 'Horas Extras al 25%', concept_category: 'Otro', amount: 20 }] } } },
  }]), { status: 409 });
});


test('editar asistencia no puede consumir las HE destinadas a pago', async () => {
  const { db } = database();
  await assert.rejects(validateDistributedRecordChange(db, record, { overtime_hours_25: 0 }), { status: 409 });
  await assert.rejects(validateDistributedRecordChange(db, record, { employee_id: 'e2' }), { status: 409 });
  await validateDistributedRecordChange(db, record, { overtime_hours_25: 1 });
});

test('el cálculo frontend utiliza solo la porción pagable y conserva jornadas sin distribuir', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../../src/pages/PayrollManagement.jsx', import.meta.url), 'utf8');
  const start = source.indexOf('const overtimeHours25Auto =');
  const end = source.indexOf('// Horas extras manuales', start);
  const calculate = new Function('empAttendance', 'enableTardinessCompensation',
    source.slice(start, end) + 'return [overtimeHours25Auto, overtimeHours35Auto];');
  const { db } = database();
  const [distributed] = await withOvertimeDistribution(db, [record]);
  assert.deepEqual(calculate([distributed], true), [1, 0]);
  assert.deepEqual(calculate([distributed, { overtime_hours_25: 2, overtime_hours_35: 1 }], false), [3, 1]);
});

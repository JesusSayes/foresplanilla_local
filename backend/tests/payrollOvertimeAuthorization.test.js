import test from 'node:test';
import assert from 'node:assert/strict';
import prisma from '../config/prisma.js';
import { authorizedOvertimeRecordIds } from '../services/payrollOvertimeAuthorization.js';
import { validateOvertimePaymentPolicy } from '../services/overtimePaymentPolicy.js';
import { overtimeEligibility } from '../controllers/payroll/payslipController.js';

const employee = { id: 'e1', department_name: 'Área de prueba', site: 'VES' };
const record = { id: 'r1', employee_id: 'e1', date: '2026-10-21', status: 'Completo', overtime_authorized: true };
const schedule = { id: 's1', employee_id: 'e1', schedule_name: 'Turno de prueba - Trabajadora',
  site: 'VES', is_active: true, overtime_authorized: false, effective_from: '2026-10-01' };
const template = { id: 't1', schedule_name: 'Turno de prueba', site: 'VES', is_active: true, overtime_authorized: false };
const alert = { attendance_record_id: 'r1', employee_id: 'e1', alert_date: '2026-10-21', status: 'Autorizado' };
const eligible = (changes = {}) => authorizedOvertimeRecordIds({
  records: [record], employees: [employee], schedules: [schedule, template], alerts: [], ...changes,
});

test('HE residuales no se pagan con horario desmarcado, aunque el registro esté autorizado', () => {
  assert.deepEqual(eligible(), []);
});
test('desmarcar la plantilla impide pagar aunque la asignación conserve la copia anterior', () => {
  assert.deepEqual(eligible({ schedules: [{ ...schedule, overtime_authorized: true }, template] }), []);
});
test('conserva excepción aprobada únicamente para su empleado y jornada', () => {
  assert.deepEqual(eligible({ alerts: [alert] }), ['r1']);
  for (const patch of [{ status: 'Pendiente' }, { status: 'Descartado' },
    { employee_id: 'otro' }, { alert_date: '2026-10-20' }, { attendance_record_id: 'otro' }]) {
    assert.deepEqual(eligible({ alerts: [{ ...alert, ...patch }] }), []);
  }
  assert.deepEqual(eligible({ alerts: [alert], records: [record, { ...record, id: 'r2', date: '2026-10-22' }] }), ['r1']);
});
test('no reabre autorizaciones revocadas ni paga vacaciones', () => {
  for (const patch of [{ overtime_authorized: false }, { status: 'Vacaciones' }]) {
    assert.deepEqual(eligible({ records: [{ ...record, ...patch }], alerts: [alert] }), []);
  }
});
test('horario y plantilla autorizados mantienen el pago salvo alerta pendiente', () => {
  const schedules = [schedule, template].map(s => ({ ...s, overtime_authorized: true }));
  assert.deepEqual(eligible({ schedules }), ['r1']);
  assert.deepEqual(eligible({ schedules, alerts: [{ ...alert, status: 'Pendiente' }] }), []);
});
test('respeta vigencia y prioridad del horario individual sobre el departamento', () => {
  const department = { id: 'd1', department_name: employee.department_name, is_active: true, overtime_authorized: true };
  assert.deepEqual(eligible({ schedules: [department, schedule, template] }), []);
  assert.deepEqual(eligible({ schedules: [department, { ...schedule, effective_from: '2026-11-01' }, template] }), ['r1']);
  assert.deepEqual(eligible({ schedules: [department, { ...schedule, effective_to: '2026-10-20' }, template] }), ['r1']);
});
test('no mezcla plantillas homónimas de otras sedes ni autoriza nombres ambiguos', () => {
  const assigned = { ...schedule, overtime_authorized: true };
  assert.deepEqual(eligible({ schedules: [assigned, template, { ...template, id: 'other', site: 'Otra sede', overtime_authorized: true }] }), []);
  assert.deepEqual(eligible({ schedules: [assigned, { ...template, overtime_authorized: true }, { ...template, id: 'duplicate' }] }), []);
  assert.deepEqual(eligible({ schedules: [assigned, { ...template, overtime_authorized: true }, { ...template, schedule_name: 'Turno' }] }), ['r1']);
});

const dbFor = ({ schedules = [schedule, template], alerts = [], manual = [], records = [record] } = {}) => ({
  $queryRawUnsafe: async (sql, ...params) => {
    assert.match(sql, /FOR SHARE/);
    if (sql.includes('FROM employee')) return [employee];
    if (sql.includes('FROM work_schedule')) return schedules;
    if (sql.includes('FROM overtime_alert')) return alerts;
    if (sql.includes('FROM horasextrasmanual')) return manual;
    if (sql.includes('SELECT id, employee_id, date')) {
      assert.deepEqual(params, [['e1'], '2026-10-01', '2026-10-31']);
      return records;
    }
    return records.filter(r => r.overtime_destination !== 'compensacion').map(r => ({ id: r.id, overtime_hours_25: 0.17 }));
  },
});
const payslip = { employee_id: 'e1', year: 2026, month: 10, overtime_hours_25: 0.17, overtime_pay: 1 };

test('backend rechaza las 0.17h guardadas y permite la misma jornada con excepción', async () => {
  await assert.rejects(validateOvertimePaymentPolicy(dbFor(), [payslip]), { status: 409 });
  await validateOvertimePaymentPolicy(dbFor({ alerts: [alert] }), [payslip]);
});
test('manuales necesitan jornada autorizada: rechaza registros sueltos y conserva excepciones', async () => {
  const manual = [{ attendance_record_id: 'r1', overtime_minutes_25: 10 }];
  const records = [{ ...record, overtime_destination: 'compensacion' }];
  await assert.rejects(validateOvertimePaymentPolicy(dbFor({ records, manual }), [payslip]), { status: 409 });
  await validateOvertimePaymentPolicy(dbFor({ records, manual, alerts: [alert] }), [payslip]);
  await assert.rejects(validateOvertimePaymentPolicy(dbFor({ records, alerts: [alert],
    manual: [{ overtime_minutes_25: 10 }] }), [payslip]), { status: 409 });
});

const response = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });
const request = { accessibleEmployeeIds: ['e1'], body: { employee_ids: ['e1'], date_from: '2026-10-01', date_to: '2026-10-31' } };

test('vista previa devuelve exactamente las jornadas elegibles del backend', async t => {
  t.mock.method(prisma, '$transaction', async callback => callback(dbFor({ alerts: [alert] })));
  const res = response();
  await overtimeEligibility(request, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { attendance_record_ids: ['r1'] });
});
test('vista previa rechaza empleados fuera del alcance y fechas inválidas antes de consultar', async t => {
  t.mock.method(prisma, '$transaction', () => assert.fail('No debe consultar'));
  for (const [patch, status] of [[{ employee_ids: ['otro'] }, 403], [{ date_from: '2026-02-30' }, 400],
    [{ date_from: '2026-11-01' }, 400], [{ employee_ids: 'e1' }, 400]]) {
    const res = response();
    await overtimeEligibility({ ...request, body: { ...request.body, ...patch } }, res);
    assert.equal(res.statusCode, status);
  }
});
test('vista previa informa fallo de consulta en lugar de autorizar con datos incompletos', async t => {
  t.mock.method(prisma, '$transaction', async () => { throw new Error('Consulta no disponible'); });
  const res = response();
  await overtimeEligibility(request, res);
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.error, 'Consulta no disponible');
});

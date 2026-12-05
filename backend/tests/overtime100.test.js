import test from 'node:test';
import assert from 'node:assert/strict';
import { stripOvertime100, withOvertime100, saveOvertime100 } from '../services/overtime100Fields.js';
import { validateSupplement, serializeSupplement } from '../services/payrollSupplements.js';
import { validateOvertimePaymentPolicy } from '../services/overtimePaymentPolicy.js';
import { getEffectiveOvertime, getNetOvertimeHours } from '../../src/lib/attendanceMetrics.js';

const manual = { employee_id: 'e1', month: 12, year: 2026, payroll_type: 'Mensual', reason: 'Registro individual', overtime_hours_100: 1, overtime_minutes_100: 30 };
test('HE 100 manuales: acepta solo esta tasa y rechaza minutos y horas inválidos', () => {
  const data = validateSupplement('HorasExtrasManual', manual, true);
  assert.equal(data.overtime_hours_25, 0);
  assert.equal(data.overtime_hours_100, 1);
  for (const patch of [{ overtime_minutes_100: 60 }, { overtime_minutes_100: 1.5 }, { overtime_hours_100: -1 }, { overtime_hours_100: '1' }]) {
    assert.throws(() => validateSupplement('HorasExtrasManual', { ...manual, ...patch }, true), { status: 400 });
  }
  assert.equal(serializeSupplement('HorasExtrasManual', { overtime_hours_100: '1.50' }).overtime_hours_100, 1.5);
});

test('campos SQL: preserva el resto, lee NUMERIC y escribe por ID sin enviar HE100 a Prisma', async () => {
  const data = { id: 'p1', overtime_hours_100: 1.5, overtime_hours_25: 2 };
  assert.deepEqual(stripOvertime100(data), { id: 'p1', overtime_hours_25: 2 });
  assert.throws(() => stripOvertime100({ overtime_hours_100: NaN }), { status: 400 });
  const db = {
    $queryRawUnsafe: async (sql, ids) => { assert.deepEqual(ids, ['p1']); return [{ id: 'p1', overtime_hours_100: '1.5' }]; },
    $executeRawUnsafe: async (sql, id, hours) => { assert.match(sql, /WHERE id = \$1/); assert.equal(id, 'p1'); assert.equal(hours, 1.5); },
  };
  assert.equal((await withOvertime100(db, 'payslip', [{ id: 'p1' }]))[0].overtime_hours_100, 1.5);
  assert.equal((await saveOvertime100(db, 'payslip', { id: 'p1' }, data)).overtime_hours_100, 1.5);
  await assert.rejects(saveOvertime100({ $executeRawUnsafe: async () => { throw new Error('rollback'); } }, 'payslip', { id: 'p1' }, data), /rollback/);
});

test('vacaciones no conservan HE100; omitir el campo no sobrescribe su valor', async () => {
  const db = { $executeRawUnsafe: async (sql, id, hours) => assert.equal(hours, 0) };
  assert.equal((await saveOvertime100(db, 'attendance_record', { id: 'r1', status: 'Vacaciones' }, { overtime_hours_100: 2 })).overtime_hours_100, 0);
  assert.deepEqual(await saveOvertime100({}, 'attendance_record', { id: 'r1' }, {}), { id: 'r1' });
});

test('compensación consume primero 25%, después 35% y finalmente 100%', () => {
  const record = { overtime_hours_25: 1, overtime_hours_35: 1, overtime_hours_100: 2 };
  assert.equal(getNetOvertimeHours(record, 2.5, 100), 1.5);
  assert.equal(getNetOvertimeHours(record, 10, 100), 0);
  assert.equal(getEffectiveOvertime({ ...record, tardiness_compensation_status: 'Activa', tardiness_compensation_minutes: 150 }, true).overtime_hours_100, 1.5);
});

test('pago 100% exige jornada autorizada y limita horas automáticas y manuales', async () => {
  const db = { $queryRawUnsafe: async sql => {
    if (sql.includes('FROM employee')) return [{ id: 'e1' }];
    if (sql.includes('FROM work_schedule')) return [{ employee_id: 'e1', is_active: true, overtime_authorized: true }];
    if (sql.includes('FROM overtime_alert')) return [];
    if (sql.includes('SELECT id, employee_id, date')) return [{ id: 'r1', employee_id: 'e1', date: '2026-12-01', overtime_authorized: true }];
    if (sql.includes('horasextrasmanual')) return [{ attendance_record_id: 'r1', overtime_minutes_100: 30 }];
    return [{ id: 'r1', overtime_hours_100: 1 }];
  } };
  const slip = { employee_id: 'e1', year: 2026, month: 12, overtime_hours_100: 0.5, overtime_hours: 0.5 };
  await validateOvertimePaymentPolicy(db, [slip]);
  await assert.rejects(validateOvertimePaymentPolicy(db, [{ ...slip, overtime_hours_100: 1.5, overtime_hours: 1.5 }]), { status: 409 });
  await assert.rejects(validateOvertimePaymentPolicy({ $queryRawUnsafe: async () => [] }, [slip]), { status: 409 });
});

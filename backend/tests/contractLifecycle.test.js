import test from 'node:test';
import assert from 'node:assert/strict';
import { nextContractStatus, normContractDate, resolveContractStatusForSave } from '../../src/lib/contractLifecycle.js';
import { correctionFor, lifecyclePlan, runContractLifecycle, normalizeContractForSave } from '../services/contractLifecycle.js';

const old = { id: 'old', employee_id: 'emp', status: 'Vigente', start_date: '2026-10-01', end_date: '2026-11-30', salary: 1200, is_digitally_signed: true };
const future = { id: 'new', employee_id: 'emp', status: 'Pendiente', start_date: '2026-12-01', end_date: '2027-01-31', salary: 1230 };

test('respeta el último día inclusivo y activa renovación el 1 de diciembre', () => {
  assert.deepEqual(lifecyclePlan([old, future], '2026-11-30'), []);
  assert.deepEqual(lifecyclePlan([old, future], '2026-12-01').map(p => [p.id, p.to]), [['old', 'Renovado'], ['new', 'Vigente']]);
  assert.equal(nextContractStatus(old, { today: '2026-12-01', contracts: [old] }), 'Vencido');
  assert.equal(resolveContractStatusForSave('Vigente', future.start_date, '2026-11-25'), 'Pendiente');
  assert.equal(normContractDate(new Date('2026-12-01T00:00:00Z')), '2026-12-01');
});

test('no activa borradores, rescindidos, cerrados ni superposiciones', () => {
  for (const c of [
    { ...future, status: 'Rescindido' }, { ...future, status: 'Vencido' },
    { ...future, notes: '[BORRADOR AUTOMÁTICO] revisar' }, { ...future, status: 'Borrador' },
  ]) assert.deepEqual(lifecyclePlan([c], '2026-12-01'), []);
  assert.deepEqual(lifecyclePlan([future, { ...future, id: 'duplicate' }], '2026-12-01'), []);
  assert.equal(nextContractStatus({ ...old, end_date: null }, { today: '2026-12-01' }), null);
});

test('corrección histórica revalida fechas y exige sucesor inequívoco', () => {
  const renewed = { ...old, status: 'Renovado' };
  assert.equal(correctionFor(renewed, [renewed, future], '2026-11-25').applicable, true);
  assert.equal(correctionFor(renewed, [renewed, future, { ...future, id: 'duplicate' }], '2026-11-25').applicable, false);
  assert.equal(correctionFor(renewed, [renewed], '2026-11-25').applicable, false);
  assert.equal(correctionFor({ ...future, status: 'Renovado' }, [future], '2026-11-25'), null);
});

function database(rows, today = '2026-12-01', failCosts = false) {
  let records = structuredClone(rows), snapshot;
  const calls = [];
  const client = { release() { calls.push('RELEASE'); }, async query(sql, values = []) {
    calls.push(sql);
    if (sql === 'BEGIN') snapshot = structuredClone(records);
    if (sql === 'ROLLBACK') records = snapshot;
    if (sql.startsWith('SELECT to_char')) return { rows: [{ today }] };
    if (sql.startsWith('SELECT * FROM contract')) return { rows: structuredClone(records) };
    if (sql.startsWith('SELECT id, employee_code')) return { rows: [{ id: 'emp', employee_code: 'FP055' }] };
    if (sql.startsWith('UPDATE contract')) records.find(c => c.id === values[0]).status = values[1];
    if (sql.startsWith('UPDATE employee') && failCosts) throw new Error('cost synchronization failed');
    return { rows: [] };
  } };
  return { pool: { connect: async () => client }, client, calls, records: () => records };
}

test('activación y remuneración atómicas, idempotentes y sin tocar firmas', async () => {
  const db = database([old, future]);
  assert.equal((await runContractLifecycle(db.pool)).applied.length, 2);
  assert.equal(db.records()[0].is_digitally_signed, true);
  assert.equal(db.records()[0].end_date, '2026-11-30');
  assert.ok(db.calls.some(sql => sql.startsWith('UPDATE employee')));
  assert.equal((await runContractLifecycle(db.pool)).applied.length, 0);
  const failed = database([old, future], '2026-12-01', true);
  await assert.rejects(runContractLifecycle(failed.pool), /cost synchronization/);
  assert.deepEqual(failed.records(), [old, future]);
  assert.equal(failed.calls.at(-2), 'ROLLBACK');
});

test('preview no escribe; apply solo cambia estados y revalida peticiones obsoletas', async () => {
  const db = database([{ ...old, status: 'Renovado' }, { ...future, status: 'Vigente' }], '2026-11-25');
  const preview = await runContractLifecycle(db.pool, { mode: 'preview' });
  assert.equal(preview.proposals.length, 2);
  assert.ok(!db.calls.some(sql => /^(UPDATE|LOCK)/.test(sql)));
  const result = await runContractLifecycle(db.pool, { mode: 'apply', corrections: preview.proposals });
  assert.equal(result.applied.length, 2);
  assert.deepEqual(db.records().map(c => c.status), ['Vigente', 'Pendiente']);
  assert.ok(!db.calls.some(sql => sql.startsWith('UPDATE employee')));
  assert.equal((await runContractLifecycle(db.pool, { mode: 'apply', corrections: preview.proposals })).skipped.length, 2);
  await assert.rejects(runContractLifecycle(db.pool, { mode: 'apply', corrections: [] }));
});

test('normalización del servidor no depende del estado enviado por el cliente', async () => {
  const db = database([], '2026-11-25');
  const c = { ...future, status: 'Vigente' };
  await normalizeContractForSave(db.client, c);
  assert.equal(c.status, 'Pendiente');
  c.status = 'Rescindido';
  await normalizeContractForSave(db.client, c);
  assert.equal(c.status, 'Rescindido');
});

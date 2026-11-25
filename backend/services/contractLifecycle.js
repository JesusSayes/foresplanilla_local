import {
  normContractDate, contractStatusOf, isCancelledContractStatus, isDraftContract,
  findRenewalSuccessor, nextContractStatus, dateRangesOverlap, contractCoversDate,
  resolveContractStatusForSave,
} from '../../src/lib/contractLifecycle.js';
import { syncEmployeeCosts } from './contractEmployeeCosts.js';

const currentDay = async client => (await client.query(
  "SELECT to_char((NOW() AT TIME ZONE 'America/Lima')::date, 'YYYY-MM-DD') AS today"
)).rows[0].today;

export async function normalizeContractForSave(client, contract) {
  if (normContractDate(contract.start_date) && !isDraftContract(contract)) {
    contract.status = resolveContractStatusForSave(contract.status, contract.start_date, await currentDay(client));
  }
}

const eligible = c => !isDraftContract(c) && !isCancelledContractStatus(c.status);
const active = c => eligible(c) && ['vigente', 'pendiente', 'renovado'].includes(contractStatusOf(c));
const overlaps = (a, b) => a.id !== b.id && a.employee_id === b.employee_id &&
  dateRangesOverlap(a.start_date, a.end_date, b.start_date, b.end_date);

export function correctionFor(contract, contracts, today) {
  if (!eligible(contract) || !normContractDate(contract.start_date)) return null;
  const status = contractStatusOf(contract);
  const start = normContractDate(contract.start_date);
  let proposal;
  if (status === 'vigente' && start > today) {
    proposal = { to: 'Pendiente', applicable: true, reason: 'La fecha de inicio todavía no llega.' };
  } else if (status === 'renovado' && contractCoversDate(contract, today)) {
    const successor = findRenewalSuccessor(contract, contracts);
    const applicable = !!successor && normContractDate(successor.start_date) > today &&
      !contracts.some(c => active(c) && overlaps(contract, c));
    proposal = {
      to: 'Vigente', applicable, successor_id: successor?.id,
      reason: applicable ? 'La renovación aún no inicia; el contrato actual sigue vigente por fecha.' :
        'No se identificó una renovación futura sin superposiciones. Revisar manualmente.',
    };
  } else if (status === 'vencido' && contractCoversDate(contract, today)) {
    proposal = { to: 'Vigente', applicable: false, reason: 'Las fechas cubren hoy. Verifique si hubo un cierre anticipado.' };
  }
  return proposal ? { id: contract.id, from: contract.status, ...proposal } : null;
}

export function lifecyclePlan(contracts, today) {
  return contracts.flatMap(contract => {
    const to = nextContractStatus(contract, { today, contracts });
    if (!to) return [];
    // Nunca elegir automáticamente entre dos contratos que cubren la misma fecha.
    if (to === 'Vigente' && contracts.some(c => active(c) && overlaps(contract, c))) return [];
    return [{ id: contract.id, from: contract.status, to, employee_id: contract.employee_id }];
  });
}

export async function runContractLifecycle(pool, { mode = 'daily', corrections = [] } = {}) {
  if (!['daily', 'preview', 'apply'].includes(mode)) throw Object.assign(new Error('Modo inválido'), { status: 400 });
  if (mode === 'apply' && (!Array.isArray(corrections) || !corrections.length || corrections.length > 500)) {
    throw Object.assign(new Error('Seleccione entre 1 y 500 correcciones'), { status: 400 });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Serializar las transiciones con altas/ediciones y otras instancias del cron.
    // La vista previa no bloquea ni modifica registros.
    if (mode !== 'preview') await client.query('LOCK TABLE contract IN SHARE ROW EXCLUSIVE MODE');
    const today = await currentDay(client);
    const { rows: contracts } = await client.query('SELECT * FROM contract ORDER BY employee_id, start_date, id');
    if (mode === 'preview') {
      const { rows: employees } = await client.query('SELECT id, employee_code, first_name, last_name FROM employee');
      const names = new Map(employees.map(e => [e.id, `${e.employee_code || ''} ${e.first_name || ''} ${e.last_name || ''}`.trim()]));
      const proposals = contracts.flatMap(c => {
        const p = correctionFor(c, contracts, today);
        return p ? [{ ...p, contract_number: c.contract_number || c.id,
          start_date: normContractDate(c.start_date), end_date: normContractDate(c.end_date),
          employee: names.get(c.employee_id) || c.employee_id }] : [];
      });
      const conflicts = [];
      const byEmployee = new Map();
      for (const c of contracts.filter(active)) {
        const previous = byEmployee.get(c.employee_id) || [];
        for (const other of previous) {
          if (overlaps(c, other)) conflicts.push({ employee: names.get(c.employee_id) || c.employee_id,
            contracts: [other.contract_number || other.id, c.contract_number || c.id],
            ranges: [other, c].map(row => `${normContractDate(row.start_date)} → ${normContractDate(row.end_date) || 'sin fin'}`) });
        }
        previous.push(c);
        byEmployee.set(c.employee_id, previous);
      }
      await client.query('COMMIT');
      return { success: true, mode, date: today, proposals, conflicts };
    }
    const byId = new Map(contracts.map(c => [c.id, c]));
    const applied = [], skipped = [];
    const requested = mode === 'daily' ? lifecyclePlan(contracts, today) : corrections;
    for (const request of requested) {
      const contract = byId.get(request.id);
      const proposal = mode === 'daily' ? request : contract && correctionFor(contract, contracts, today);
      if (!contract || !proposal || (mode === 'apply' && !proposal.applicable) || proposal.to !== request.to || contract.status === request.to) {
        skipped.push({ id: request.id, reason: 'La condición cambió. Actualice la revisión.' });
        continue;
      }
      await client.query('UPDATE contract SET status = $2, updated_date = NOW() WHERE id = $1', [contract.id, proposal.to]);
      contract.status = proposal.to;
      applied.push(proposal);
    }
    // La corrección histórica solo cambia estados. El proceso diario sincroniza
    // remuneración y activación en la misma transacción; un fallo permite reintentar.
    if (mode === 'daily') {
      const employees = new Set(applied.filter(p => p.to === 'Vigente').map(p => p.employee_id));
      for (const employee_id of employees) await syncEmployeeCosts(client, { employee_id });
    }
    await client.query('COMMIT');
    return { success: true, mode, date: today, applied, skipped };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

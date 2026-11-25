import { createClientFromRequest } from 'npm:@base44/sdk@0.8.54';
import {
  limaToday,
  normContractDate,
  contractStatusOf,
  isCancelledContractStatus,
  isDraftContract,
  findRenewalSuccessor,
  nextContractStatus,
  dateRangesOverlap,
  pickEffectiveContract,
} from '../../shared/contractLifecycle.ts';

/**
 * Estados de contrato por fecha (día de Lima).
 *
 * mode "daily"   → aplica las transiciones de vigencia (idempotente):
 *                  Pendiente → Vigente, anterior → Renovado, terminado → Vencido.
 * mode "preview" → devuelve, sin escribir, las correcciones revisables de
 *                  estados inconsistentes y las superposiciones detectadas.
 * mode "apply"   → aplica solo las correcciones indicadas que sigan siendo
 *                  válidas; escribe únicamente el estado.
 *
 * Nunca modifica fechas, remuneraciones ni firmas.
 */

const PAGE = 200;
const MAX_RECORDS = 20000;
const BULK = 100;

async function listAll(entity, sortField) {
  const results = [];
  const seen = new Set();
  for (let skip = 0; skip < MAX_RECORDS; skip += PAGE) {
    const raw = await entity.list(sortField, PAGE, skip);
    const items = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.items) ? raw.items : []);
    const fresh = items.filter((item) => item && item.id && !seen.has(item.id));
    if (fresh.length === 0) break;
    fresh.forEach((item) => seen.add(item.id));
    results.push(...fresh);
    if (items.length < PAGE) break;
  }
  return results;
}

/** Corrección revisable de un contrato cuyo estado no coincide con sus fechas. */
function proposalFor(contract, contracts, today) {
  const status = contractStatusOf(contract);
  if (!status || isCancelledContractStatus(status) || isDraftContract(contract)) return null;
  const start = normContractDate(contract.start_date);
  if (!start) return null;

  if (status === "vigente" && start > today) {
    return {
      id: contract.id,
      from: contract.status,
      to: "Pendiente",
      applicable: true,
      reason: `Marcado Vigente pero su inicio (${start}) todavía no llega.`,
      successor_id: null,
    };
  }

  if (status === "vencido") {
    const end = normContractDate(contract.end_date);
    if (start <= today && (!end || end >= today)) {
      return {
        id: contract.id,
        from: contract.status,
        to: "Vigente",
        applicable: false,
        reason: `Marcado Vencido, pero sus fechas (${start} → ${end || "sin fin"}) todavía cubren hoy. Verificar si terminó antes o si corresponde Vigente.`,
        successor_id: null,
      };
    }
    return null;
  }

  if (status === "renovado") {
    const end = normContractDate(contract.end_date);
    if (end && end < today) return null;
    const successor = findRenewalSuccessor(contract, contracts);
    const successorStart = successor ? normContractDate(successor.start_date) : null;
    const applicable = !!successor && !!successorStart && successorStart > today;
    return {
      id: contract.id,
      from: contract.status,
      to: "Vigente",
      applicable,
      reason: applicable
        ? `Marcado Renovado pero sigue vigente por fecha (fin ${end || "sin fin"}); su renovación ${successor.contract_number || successor.id} inicia el ${successorStart}.`
        : "Marcado Renovado y aún vigente por fecha, pero no se identificó con certeza su renovación: revisar manualmente.",
      successor_id: successor ? successor.id : null,
    };
  }

  return null;
}

export default async function (req: Request): Promise<Response> {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin') return Response.json({ error: 'Forbidden' }, { status: 403 });

    const body = await req.json().catch(() => ({}));
    const mode = body.mode === 'preview' || body.mode === 'apply' ? body.mode : 'daily';
    const dryRun = body.dry_run === true;
    const today = limaToday();
    const db = base44.asServiceRole;

    const contracts = await listAll(db.entities.Contract, '-start_date');
    const byId = new Map(contracts.map((c) => [c.id, c]));

    if (mode === 'preview') {
      const employees = await listAll(db.entities.Employee, '-created_date');
      const employeeName = new Map(
        employees.map((e) => [
          e.id,
          `${e.employee_code || ''} ${e.first_name || ''} ${e.last_name || ''}`.trim(),
        ])
      );

      const proposals = contracts
        .map((c) => {
          const proposal = proposalFor(c, contracts, today);
          if (!proposal) return null;
          return {
            ...proposal,
            contract_number: c.contract_number || c.id,
            start_date: normContractDate(c.start_date),
            end_date: normContractDate(c.end_date),
            employee: employeeName.get(c.employee_id) || '',
          };
        })
        .filter(Boolean);

      const byEmployee = new Map();
      contracts.forEach((c) => {
        const status = contractStatusOf(c);
        if (!c.employee_id || isCancelledContractStatus(status) || isDraftContract(c)) return;
        if (!['vigente', 'pendiente', 'renovado'].includes(status)) return;
        const list = byEmployee.get(c.employee_id) || [];
        list.push(c);
        byEmployee.set(c.employee_id, list);
      });

      const conflicts = [];
      byEmployee.forEach((list, employeeId) => {
        for (let i = 0; i < list.length; i += 1) {
          for (let j = i + 1; j < list.length; j += 1) {
            const a = list[i];
            const b = list[j];
            if (!dateRangesOverlap(a.start_date, a.end_date, b.start_date, b.end_date)) continue;
            conflicts.push({
              employee: employeeName.get(employeeId) || employeeId,
              contracts: [a.contract_number || a.id, b.contract_number || b.id],
              ranges: [
                `${normContractDate(a.start_date) || '?'} → ${normContractDate(a.end_date) || 'sin fin'}`,
                `${normContractDate(b.start_date) || '?'} → ${normContractDate(b.end_date) || 'sin fin'}`,
              ],
            });
          }
        }
      });

      return Response.json({ success: true, mode, date: today, proposals, conflicts });
    }

    if (mode === 'apply') {
      const requested = Array.isArray(body.corrections) ? body.corrections.slice(0, 500) : [];
      if (requested.length === 0) {
        return Response.json({ error: 'corrections is required' }, { status: 400 });
      }

      const updates = [];
      const applied = [];
      const skipped = [];

      for (const item of requested) {
        const contract = byId.get(item && item.id);
        if (!contract) {
          skipped.push({ id: item && item.id, reason: 'Contrato no encontrado' });
          continue;
        }
        const proposal = proposalFor(contract, contracts, today);
        if (!proposal || !proposal.applicable || proposal.to !== item.to) {
          skipped.push({
            id: contract.id,
            contract_number: contract.contract_number,
            reason: 'La condición cambió: ya no requiere corrección',
          });
          continue;
        }
        updates.push({ id: contract.id, status: proposal.to });
        applied.push({
          id: contract.id,
          contract_number: contract.contract_number,
          from: contract.status,
          to: proposal.to,
        });
      }

      for (let i = 0; i < updates.length; i += BULK) {
        await db.entities.Contract.bulkUpdate(updates.slice(i, i + BULK));
      }

      return Response.json({ success: true, mode, date: today, applied, skipped });
    }

    // ── mode "daily": transiciones de vigencia ────────────────────────────────
    const planned = [];
    for (const contract of contracts) {
      const to = nextContractStatus(contract, { today, contracts });
      if (to && to !== contract.status) {
        planned.push({
          id: contract.id,
          employee_id: contract.employee_id,
          contract_number: contract.contract_number,
          from: contract.status,
          to,
        });
      }
    }

    if (dryRun || planned.length === 0) {
      return Response.json({
        success: true,
        mode: 'daily',
        date: today,
        dry_run: dryRun,
        scanned: contracts.length,
        planned,
        applied: 0,
        employees_synced: 0,
      });
    }

    for (let i = 0; i < planned.length; i += BULK) {
      await db.entities.Contract.bulkUpdate(
        planned.slice(i, i + BULK).map((p) => ({ id: p.id, status: p.to }))
      );
    }

    // El sueldo y los costos del trabajador se toman del contrato efectivo de hoy
    // cuando una renovación empieza a regir; nunca antes por fecha.
    const plannedById = new Map(planned.map((p) => [p.id, p]));
    const updatedContracts = contracts.map((c) => {
      const change = plannedById.get(c.id);
      return change ? { ...c, status: change.to } : c;
    });
    const activatedEmployees = [
      ...new Set(planned.filter((p) => p.to === 'Vigente').map((p) => p.employee_id).filter(Boolean)),
    ];

    let synced = 0;
    for (let i = 0; i < activatedEmployees.length; i += 6) {
      const batch = activatedEmployees.slice(i, i + 6);
      const results = await Promise.allSettled(
        batch.map(async (employeeId) => {
          const effective = pickEffectiveContract(
            updatedContracts.filter((c) => c.employee_id === employeeId),
            today
          );
          if (!effective) return null;
          await db.entities.Employee.update(employeeId, {
            base_salary: effective.salary ?? 0,
            activity_cost: effective.activity_cost ?? 0,
            food_cost: effective.food_cost ?? 0,
            transport_cost: effective.transport_cost ?? 0,
          });
          return effective.id;
        })
      );
      synced += results.filter((r) => r.status === 'fulfilled' && r.value).length;
    }

    return Response.json({
      success: true,
      mode: 'daily',
      date: today,
      scanned: contracts.length,
      planned,
      applied: planned.length,
      employees_synced: synced,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}
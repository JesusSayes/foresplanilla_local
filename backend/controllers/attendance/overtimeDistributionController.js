import prisma from '../../config/prisma.js';
import { canAccessEmployee } from '../../middleware/authorization.js';
import { getDistribution, overtimeBalance, pendingCompensationMinutes, setDistribution } from '../../services/overtimeDistribution.js';

const respondError = (res, error) => res.status(error.code === 'P2034' ? 409 : error.status || 500)
  .json({ error: error.code === 'P2034' ? 'El saldo cambió. Actualice e intente nuevamente.' : error.message });

async function accessibleRecord(db, req) {
  const record = await db.attendance_record.findUnique({ where: { id: req.params.id } });
  if (!record) throw Object.assign(new Error('Asistencia no encontrada'), { status: 404 });
  if (!canAccessEmployee(req, record.employee_id)) throw Object.assign(new Error('Acceso denegado al empleado'), { status: 403 });
  return record;
}

export async function get(req, res) {
  try {
    const record = await accessibleRecord(prisma, req);
    const distribution = await getDistribution(prisma, record.id);
    const pending = await pendingCompensationMinutes(prisma, record.id);
    res.json({ attendance_record_id: record.id, configured: Boolean(distribution),
      ...distribution, ...overtimeBalance(record, distribution, pending) });
  } catch (error) { respondError(res, error); }
}

export async function put(req, res) {
  try {
    const result = await prisma.$transaction(async db => {
      const record = await accessibleRecord(db, req);
      return setDistribution(db, record, req.body, req.user?.email || req.access?.employee?.id || 'system');
    }, { isolationLevel: 'Serializable' });
    res.json(result);
  } catch (error) { respondError(res, error); }
}

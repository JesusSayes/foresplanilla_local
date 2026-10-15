import { withOvertimeDistribution, validateDistributedRecordChange } from '../../services/overtimeDistribution.js';
import { attendanceDateFilter } from '../../utils/attendanceDateFilter.js';
import { editedAttendanceTardiness } from '../../services/editedAttendanceTardiness.js';
import { normalizeVacationAttendance, isVacationAttendance, hasApprovedVacation } from "../../services/vacationAttendance.js";
import prisma from "../../config/prisma.js";

import crypto from 'crypto';
import { canAccessEmployee } from "../../middleware/authorization.js";
import {
  AUTO_CALCULATED_ATTENDANCE_FIELDS,
  MANUAL_PROTECTION_METADATA_FIELDS,
  changedAutoCalculatedFields,
  manualModifierData,
  mergeProtectedFields,
} from "../../utils/manualAttendanceProtection.js";
import { isEmploymentDateValid } from "../../utils/employmentDate.js";

const serializeRecord = (r) => ({
  ...r,
  date: r.date ? r.date.toISOString().slice(0, 10) : null,
  worked_hours:       r.worked_hours       != null ? Number(r.worked_hours)       : null,
  regular_hours:      r.regular_hours      != null ? Number(r.regular_hours)      : null,
  overtime_hours_25:  r.overtime_hours_25  != null ? Number(r.overtime_hours_25)  : null,
  overtime_hours_35:  r.overtime_hours_35  != null ? Number(r.overtime_hours_35)  : null,
});

export const getAll = async (req, res) => {
  try {
    const { sort = '-date' } = req.query;
    const desc = sort.startsWith('-');
    const field = sort.replace('-', '');

    const records = await prisma.attendance_record.findMany({
      where: req.accessibleEmployeeIds === null ? {} : { employee_id: { in: req.accessibleEmployeeIds } },
      orderBy: { [field]: desc ? 'desc' : 'asc' }
    });
    res.json(await withOvertimeDistribution(prisma, records.map(serializeRecord)));
  } catch (error) {
    console.error('Error obteniendo attendance record', error);
    res.status(500).json({ error: error.message });
  }
};

export const getById =  async (req, res) => {
  try {
    const record = await prisma.attendance_record.findUnique({
      where: { id: req.params.id },
      // include: { employee: true, schedule: true, incidents: true }
    });
    if (!record) return res.status(404).json({ error: 'Record not found' });
    if (!canAccessEmployee(req, record.employee_id)) return res.status(403).json({ error: 'Acceso denegado al empleado' });
    res.json((await withOvertimeDistribution(prisma, [serializeRecord(record)]))[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const generateId = () => crypto.randomBytes(12).toString('hex'); // 24 chars

export const create = async (req, res) => {
  try {
    console.log('AttendanceRecord.create body:', req.body);

    const data = { ...req.body };
    if (!canAccessEmployee(req, data.employee_id)) return res.status(403).json({ error: 'Acceso denegado al empleado' });
    const employee = await prisma.employee.findUnique({ where: { id: data.employee_id } });
    if (!employee) return res.status(404).json({ error: 'Empleado no encontrado' });
    if (!isEmploymentDateValid(employee, data.date)) {
      return res.status(409).json({ error: 'No se puede crear asistencia fuera del período laboral del empleado' });
    }
    if (data.overtime_authorized === true && (isVacationAttendance(data) || await hasApprovedVacation(prisma, data.employee_id, data.date))) {
      return res.status(409).json({ error: 'No se pueden autorizar horas extras durante vacaciones aprobadas' });
    }
    Object.assign(data, await normalizeVacationAttendance(prisma, data));
    const now = new Date();

    const shouldProtectInitialValues = data.status === "Justificado" ||
      data.status === "Vacaciones" ||
      data.status === "Permiso sin goce";
    const protectedFields = shouldProtectInitialValues
      ? [...AUTO_CALCULATED_ATTENDANCE_FIELDS].filter(field => Object.hasOwn(data, field))
      : [];

    const record = await prisma.attendance_record.create({
      data: {
        id: data.id || generateId(), // id similar a los existentes
        employee_id: data.employee_id,
        date: data.date ? new Date(data.date) : null,
        clock_in: data.clock_in,
        clock_out: data.clock_out,
        scheduled_start: data.scheduled_start,
        scheduled_end: data.scheduled_end,
        worked_hours: data.worked_hours,
        regular_hours: data.regular_hours,
        overtime_hours_25: data.overtime_hours_25,
        overtime_hours_35: data.overtime_hours_35,
        overtime_authorized: data.overtime_authorized,
        is_late: data.is_late ?? false,
        late_minutes: data.late_minutes ?? 0,
        is_absent: data.is_absent ?? false,
        status: data.status,
        notes: data.notes,
        created_date: data.created_date ? new Date(data.created_date) : now,
        updated_date: data.updated_date ? new Date(data.updated_date) : now,
        created_by_id: data.created_by_id ?? null,
        created_by: data.created_by ?? null,
        is_sample: data.is_sample ?? false,
        manually_protected_fields: protectedFields,
        ...(protectedFields.length > 0 ? manualModifierData(req.access?.employee) : {}),
      },
    });
    res.status(201).json(serializeRecord(record));
  } catch (error) {
    console.error('Error en AttendanceRecord.create:', error);
    res.status(500).json({ error: error.message });
  }
};

export const update = async (req, res) => {
  try {
    const data = { ...req.body, };
    const existing = await prisma.attendance_record.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: 'Record not found' });
    if (!canAccessEmployee(req, existing.employee_id)) return res.status(403).json({ error: 'Acceso denegado al empleado' });
    if (data.employee_id && !canAccessEmployee(req, data.employee_id)) return res.status(403).json({ error: 'Acceso denegado al empleado' });

    if (data.employee_id || data.date) {
      const targetEmployee = await prisma.employee.findUnique({
        where: { id: data.employee_id || existing.employee_id },
      });
      if (!targetEmployee) return res.status(404).json({ error: 'Empleado no encontrado' });
      if (!isEmploymentDateValid(targetEmployee, data.date || existing.date)) {
        return res.status(409).json({ error: 'No se puede mover la asistencia fuera del período laboral del empleado' });
      }
    }

    for (const field of MANUAL_PROTECTION_METADATA_FIELDS) {
      delete data[field];
    }

    // Solo incluir date si viene en el request
    if (req.body.date) {
      data.date = new Date(req.body.date);
    } else {
      delete data.date;
    }

    if (data.overtime_authorized === true && (isVacationAttendance(existing) || isVacationAttendance(data) ||
      await hasApprovedVacation(prisma, data.employee_id || existing.employee_id, data.date || existing.date))) {
      return res.status(409).json({ error: 'No se pueden autorizar horas extras durante vacaciones aprobadas' });
    }
    Object.assign(data, await editedAttendanceTardiness(prisma, existing, data));
    Object.assign(data, await normalizeVacationAttendance(prisma, { ...existing, ...data }));
    const changedFields = changedAutoCalculatedFields(existing, data);
    if (changedFields.length > 0) {
      data.manually_protected_fields = mergeProtectedFields(existing, changedFields);
      Object.assign(data, manualModifierData(req.access?.employee));
    }
    data.updated_date = new Date();

    const changesOvertime = ['employee_id', 'date', 'overtime_hours_25', 'overtime_hours_35',
      'tardiness_compensation_minutes', 'tardiness_compensation_status'].some(field => Object.hasOwn(data, field));
    const record = changesOvertime
      ? await prisma.$transaction(async db => {
          await db.$queryRawUnsafe('SELECT id FROM public.attendance_record WHERE id = $1 FOR UPDATE', req.params.id);
          const current = await db.attendance_record.findUnique({ where: { id: req.params.id } });
          if (!current || !canAccessEmployee(req, current.employee_id)) throw Object.assign(new Error('Asistencia no disponible'), { status: 403 });
          await validateDistributedRecordChange(db, current, data);
          return db.attendance_record.update({ where: { id: req.params.id }, data });
        }, { isolationLevel: 'Serializable' })
      : await prisma.attendance_record.update({ where: { id: req.params.id }, data });

    res.json(serializeRecord(record));
  } catch (error) {
    res.status(error.code === 'P2034' ? 409 : error.status || 500).json({ error: error.code === 'P2034' ? 'El saldo cambió. Actualice e intente nuevamente.' : error.message });
  }
};

export const remove = async (req, res) => {
  try {
    const existing = await prisma.attendance_record.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: 'Record not found' });
    if (!canAccessEmployee(req, existing.employee_id)) return res.status(403).json({ error: 'Acceso denegado al empleado' });
    await prisma.attendance_record.delete({
      where: { id: req.params.id }
    });
    res.status(204).send();
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

export const filter = async (req, res) => {
  try {
    const { sort = '-created_date' } = req.query;
    const desc = sort.startsWith('-');
    const field = sort.replace('-', '');

    const filters = req.body || {};
    const where = {};
    if (req.accessibleEmployeeIds !== null) {
      where.employee_id = { in: req.accessibleEmployeeIds };
    }

    // log de lo que llega
    console.log('AttendanceRecord.filter body:', req.body);

    // Fecha exacta o rango { $gte, $lte } enviado por el frontend
    if (filters.date) {
      try {
        where.date = attendanceDateFilter(filters.date);
      } catch (error) {
        return res.status(400).json({ error: error.message });
      }
    }

    if (filters.employee_id) {
      if (typeof filters.employee_id === 'object') {
        const ids = filters.employee_id.$in;
        if (Object.keys(filters.employee_id).length !== 1 || !Array.isArray(ids) ||
            ids.some(id => typeof id !== 'string' || !id)) {
          return res.status(400).json({ error: 'Filtro de empleados inválido' });
        }
        where.employee_id = { in: ids.filter(id => canAccessEmployee(req, id)) };
      } else {
        if (!canAccessEmployee(req, filters.employee_id)) return res.status(403).json({ error: 'Acceso denegado al empleado' });
        where.employee_id = filters.employee_id;
      }
    }

    if (filters.status) {
      where.status = filters.status;
    }

    const records = await prisma.attendance_record.findMany({
      where,
      orderBy: { [field]: desc ? 'desc' : 'asc' }
    });

    res.json(await withOvertimeDistribution(prisma, records.map(serializeRecord)));
  } catch (error) {
    console.error('Filter records error:', error);
    res.status(500).json({ error: error.message });
  }
};

const controller = {
  getAll,
  getById,
  create,
  update,
  delete: remove,
  filter,
};

export default controller;

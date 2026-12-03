import { stripOvertime100, withOvertime100, saveOvertime100 } from "../../services/overtime100Fields.js";
import { applyVacationAdvances, releaseVacationAdvances, guardVacationAdvanceUpdate } from '../../services/vacationAdvancePayroll.js';
import { applyLoanDisbursements, releaseLoanDisbursements, guardDisbursementUpdate,
  stripDisbursementAmount, exposePayslipDisbursement } from '../../services/loanDisbursement.js';
import { validateMedicalPayroll } from '../../services/medicalPayrollValidation.js';
import { applyLoanInstallments, revertLoanInstallments } from "../../services/loanPayroll.js";
import prisma from "../../config/prisma.js";
import { validateOvertimePaymentPolicy } from "../../services/overtimePaymentPolicy.js";
import { loadAuthorizedOvertimeRecordIds } from "../../services/payrollOvertimeAuthorization.js";
import { canAccessEmployee, employeeScopeWhere } from "../../middleware/authorization.js";

import { generate24HexId } from '../../utils/idGenerator.js'

const MODEL = prisma.payslip;
const changesLoanSchedule = data => ['loan_deduction', 'employee_id', 'month', 'year', 'payroll_type']
  .some(field => Object.hasOwn(data, field));

export const overtimeEligibility = async (req, res) => {
  try {
    const { employee_ids, date_from, date_to } = req.body;
    const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
    if (!Array.isArray(employee_ids) || employee_ids.some(id => typeof id !== 'string' || !id) ||
        !validDate(date_from) || !validDate(date_to) || date_from > date_to) {
      return res.status(400).json({ error: 'Empleados o período de asistencia inválidos' });
    }
    if (employee_ids.some(id => !canAccessEmployee(req, id))) {
      return res.status(403).json({ error: 'Acceso denegado al empleado' });
    }
    const ids = await prisma.$transaction(db =>
      loadAuthorizedOvertimeRecordIds(db, [...new Set(employee_ids)], date_from, date_to),
    { isolationLevel: 'RepeatableRead' });
    res.json({ attendance_record_ids: ids });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

export const getAll = async (req, res) => {
  try {

    const desc = true;
    const sortField = 'id'

    const payslips = await MODEL.findMany({
      where: employeeScopeWhere(req),
      orderBy: { [sortField]: desc ? 'desc' : 'asc' },
    });

    res.json(exposePayslipDisbursement(await withOvertime100(prisma, "payslip", payslips)));

  } catch (error) {
    console.error('Error obteniendo payslips', error);
    res.status(500).json({ error: error.message });
  }
};

export const getById = async (req, res) => {
  try {

    const payslip = await prisma.payslip.findUnique({
      where: { id: req.params.id },
      include: { employee: true }
    });

    if (!payslip)
      return res.status(404).json({ error: 'Payslip not found' });

    if (!canAccessEmployee(req, payslip.employee_id)) {
      return res.status(403).json({ error: 'Acceso denegado al empleado' });
    }

    res.json(exposePayslipDisbursement((await withOvertime100(prisma, "payslip", [payslip]))[0]));

  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

export const create = async (req, res) => {
  try {
    if (req.body?.employee_id && !canAccessEmployee(req, req.body.employee_id)) {
      return res.status(403).json({ error: 'Acceso denegado al empleado' });
    }

    const payslip = await prisma.$transaction(async db => {
      await validateMedicalPayroll(db, [req.body]);
      await validateOvertimePaymentPolicy(db, [req.body]);
      const created = await db.payslip.create({ data: stripOvertime100(stripDisbursementAmount(req.body)) });
      await saveOvertime100(db, "payslip", created, req.body);
      const validated = { ...created, loan_disbursement: req.body.loan_disbursement,
        disbursement_paid_amount: req.body.disbursement_paid_amount, pending_payment_amount: req.body.pending_payment_amount };
      await applyLoanDisbursements(db, [validated]);
      Object.assign(created, validated);
      await applyLoanInstallments(db, [created]);
      await applyVacationAdvances(db, [created]);
      return created;
    }, { isolationLevel: "Serializable" });

    res.status(201).json(exposePayslipDisbursement((await withOvertime100(prisma, "payslip", [payslip]))[0]));

  } catch (error) {
    res.status(error.code === 'P2034' ? 409 : error.status || 500).json({ error: error.code === 'P2034' ? 'Los datos cambiaron. Actualice e intente nuevamente.' : error.message });
  }
};

export const bulkCreate = async (req, res) => {

  try {

    console.log("bulkCreate iniciado");

    const payslips = req.body;

    if (!Array.isArray(payslips) || payslips.length === 0) {
      return res.status(400).json({
        success: false,
        message: "No hay payslips para insertar",
        data: []
      });
    }

    const forbiddenPayslip = payslips.find(p => p?.employee_id && !canAccessEmployee(req, p.employee_id));
    if (forbiddenPayslip) {
      return res.status(403).json({ error: 'Acceso denegado al empleado' });
    }

    const formattedPayslips = payslips.map(p => {

      let paymentDate = null;
      let attendancePeriodStart = null;
      let attendancePeriodEnd = null;

      if (p.payment_date) {
        const d = new Date(p.payment_date);
        if (!isNaN(d.getTime())) paymentDate = d;
      }

      if (p.attendance_period_start) {
        const d = new Date(p.attendance_period_start);
        if (!isNaN(d.getTime())) attendancePeriodStart = d;
      }

      if (p.attendance_period_end) {
        const d = new Date(p.attendance_period_end);
        if (!isNaN(d.getTime())) attendancePeriodEnd = d;
      }

      return {
        id: generate24HexId(),
        created_date: new Date(),
        updated_date: new Date(),
        created_by: p.created_by || "system",
        employee_id: p.employee_id || null,
        period: p.period || null,
        attendance_period_start: attendancePeriodStart,
        attendance_period_end: attendancePeriodEnd,
        month: p.month ? Number(p.month) : null,
        year: p.year ? Number(p.year) : null,
        payroll_type: p.payroll_type || null,
        payroll_number: p.payroll_number || null,
        advance_payment_id: p.advance_payment_id || null,
        worked_days: Number(p.worked_days || 0),
        non_worked_days: Number(p.non_worked_days || 0),
        subsidized_days: Number(p.subsidized_days || 0),
        regular_hours: Number(p.regular_hours || 0),
        overtime_hours: Number(p.overtime_hours || 0),
        overtime_hours_25: Number(p.overtime_hours_25 || 0),
        overtime_hours_35: Number(p.overtime_hours_35 || 0),
        overtime_hours_100: Number(p.overtime_hours_100 || 0),
        base_salary: Number(p.base_salary || 0),
        family_allowance: Number(p.family_allowance || 0),
        activity_cost_amount: Number(p.activity_cost_amount || 0),
        food_cost_amount: Number(p.food_cost_amount || 0),
        transport_cost_amount: Number(p.transport_cost_amount || 0),
        overtime_pay: Number(p.overtime_pay || 0),
        bonuses: Number(p.bonuses || 0),
        commissions: Number(p.commissions || 0),
        other_income: Number(p.other_income || 0),
        total_income: Number(p.total_income || 0),
        pension_deduction: Number(p.pension_deduction || 0),
        health_insurance: Number(p.health_insurance || 0),
        income_tax: Number(p.income_tax || 0),
        tardiness_discount: Number(p.tardiness_discount || 0),
        early_departure_discount: Number(p.early_departure_discount || 0),
        absence_discount: Number(p.absence_discount || 0),
        loan_deduction: Number(p.loan_deduction || 0),
        loan_disbursement: Number(p.loan_disbursement || 0),
        advance_deduction: Number(p.advance_deduction || 0),
        other_deductions: Number(p.other_deductions || 0),
        total_deductions: Number(p.total_deductions || 0),
        net_pay: Number(p.net_pay || 0),
        payment_date: paymentDate,
        pdf_url: p.pdf_url || null,
        status: p.status || "generated",
        notes: p.notes || null,
        created_by_id: p.created_by_id || null,
        is_sample: p.is_sample || false,
        ...(p.calculation_summary != null
          ? { calculation_summary: p.calculation_summary }
          : {})
      };

    });

    console.log("registros a insertar:", formattedPayslips.length);

    const chunkSize = 50;
    const replaceExisting = req.query.replace === 'true';
    const persistPayslips = async (db) => {
      await validateMedicalPayroll(db, formattedPayslips, { replace: replaceExisting });
      await validateOvertimePaymentPolicy(db, formattedPayslips);
      if (replaceExisting) {
        const replacementGroups = Object.values(formattedPayslips.reduce((groups, payslip) => {
          const key = `${payslip.month}-${payslip.year}-${payslip.payroll_type}`;
          groups[key] ??= {
            month: payslip.month,
            year: payslip.year,
            payroll_type: payslip.payroll_type,
            employeeIds: []
          };
          groups[key].employeeIds.push(payslip.employee_id);
          return groups;
        }, {}));

        const stale = await db.payslip.findMany({
          where: {
            OR: replacementGroups.map(group => ({
              month: group.month,
              year: group.year,
              payroll_type: group.payroll_type,
              employee_id: { in: group.employeeIds }
            }))
          }
        });
        if (stale.some(p => p.calculation_summary?.medical_subsidy &&
            (['Aprobada', 'Pagada'].includes(p.status) || p.digital_signature_url))) {
          throw Object.assign(new Error('No se pueden reemplazar boletas médicas aprobadas, pagadas o firmadas'), { status: 409 });
        }
        await releaseVacationAdvances(db, stale);
        await releaseLoanDisbursements(db, stale);
        await revertLoanInstallments(db, stale.map(p => p.id));
        await db.payslip.deleteMany({ where: { id: { in: stale.map(p => p.id) } } });
      }

      for (let i = 0; i < formattedPayslips.length; i += chunkSize) {
        const chunk = formattedPayslips.slice(i, i + chunkSize);
        console.log(`insertando chunk ${i} - ${i + chunk.length}`);
        await db.payslip.createMany({ data: chunk.map(p => stripOvertime100(stripDisbursementAmount(p))) });
      }
      for (const payslip of formattedPayslips) await saveOvertime100(db, "payslip", payslip, payslip);
      await applyLoanDisbursements(db, formattedPayslips);
      await applyLoanInstallments(db, formattedPayslips);
      await applyVacationAdvances(db, formattedPayslips);
    };

    // Validar todo el lote antes de borrar o insertar; nunca guardar un lote parcial.
    await prisma.$transaction(persistPayslips, { isolationLevel: "Serializable" });

    console.log("bulkCreate terminado");

    const result = await prisma.payslip.findMany({
      where: { id: { in: formattedPayslips.map(payslip => payslip.id) } }
    });

    res.json({
      success: true,
      message: "Payslips creados correctamente",
      data: exposePayslipDisbursement(await withOvertime100(prisma, "payslip", result))
    });

  } catch (error) {

    console.error("Error en bulkCreate:", error);

    res.status(error.code === 'P2034' ? 409 : error.status || 500).json({
      success: false,
      message: error.message,
      data: []
    });
  }
};

export const update = async (req, res) => {
  try {
    const current = await prisma.payslip.findUnique({
      where: { id: req.params.id }
    });

    if (!current) return res.status(404).json({ error: 'Payslip not found' });
    if (!canAccessEmployee(req, current.employee_id) ||
        (req.body?.employee_id && !canAccessEmployee(req, req.body.employee_id))) {
      return res.status(403).json({ error: 'Acceso denegado al empleado' });
    }

    const payslip = await prisma.$transaction(async db => {
      const latestRow = await db.payslip.findUnique({ where: { id: req.params.id } });
      const latest = latestRow ? (await withOvertime100(db, "payslip", [latestRow]))[0] : null;
      if (!latest) throw Object.assign(new Error('Payslip not found'), { status: 404 });
      if (!canAccessEmployee(req, latest.employee_id)) {
        throw Object.assign(new Error('Acceso denegado al empleado'), { status: 403 });
      }
      if (latest.calculation_summary?.medical_subsidy && Object.hasOwn(req.body, 'calculation_summary') && !req.body.calculation_summary?.medical_subsidy) {
        throw Object.assign(new Error('No se puede eliminar el detalle médico de una boleta mediante una actualización'), { status: 409 });
      }
      guardDisbursementUpdate(latest, req.body);
      guardVacationAdvanceUpdate(latest, req.body);
      await validateMedicalPayroll(db, [{ ...latest, ...req.body }]);
      await validateOvertimePaymentPolicy(db, [{ ...latest, ...req.body }]);
      if (changesLoanSchedule(req.body)) await revertLoanInstallments(db, [latest.id]);
      const updated = await db.payslip.update({ where: { id: req.params.id }, data: stripOvertime100(stripDisbursementAmount(req.body)) });
      await saveOvertime100(db, "payslip", updated, req.body);
      if (changesLoanSchedule(req.body)) await applyLoanInstallments(db, [updated]);
      return updated;
    }, { isolationLevel: 'Serializable' });

    res.json(exposePayslipDisbursement((await withOvertime100(prisma, "payslip", [payslip]))[0]));

  } catch (error) {
    res.status(error.code === 'P2034' ? 409 : error.status || 500).json({ error: error.code === 'P2034' ? 'Los datos cambiaron. Actualice e intente nuevamente.' : error.message });
  }
};

export const bulkUpdate = async (req, res) => {
  try {
    const updates = req.body;

    if (!Array.isArray(updates) || updates.length === 0 || updates.some(item => !item?.id)) {
      return res.status(400).json({ error: 'Se requiere una lista de boletas con id' });
    }

    const ids = [...new Set(updates.map(item => item.id))];
    if (ids.length !== updates.length) {
      return res.status(400).json({ error: 'La lista contiene ids duplicados' });
    }

    const currentPayslips = await prisma.payslip.findMany({
      where: { id: { in: ids } },
      select: { id: true, employee_id: true }
    });

    if (currentPayslips.length !== ids.length) {
      return res.status(404).json({ error: 'Una o más boletas no existen' });
    }

    if (currentPayslips.some(payslip => !canAccessEmployee(req, payslip.employee_id)) ||
        updates.some(item => item.employee_id && !canAccessEmployee(req, item.employee_id))) {
      return res.status(403).json({ error: 'Acceso denegado a una o más boletas' });
    }

    const signatureUpdates = updates.filter(item => item.digital_signature_url);
    if (signatureUpdates.length > 0) {
      const [employee, company] = await Promise.all([
        prisma.employee.findFirst({
          where: { work_email: req.user.email },
          select: { document_number: true }
        }),
        prisma.company_info.findFirst({ orderBy: { created_date: 'desc' } })
      ]);

      const userDni = String(employee?.document_number || '').trim();
      const authorizedSigners = [
        {
          enabled: true,
          dni: company?.legal_representative_dni,
          name: company?.legal_representative,
          position: company?.legal_representative_position || 'Gerente General',
          signatureUrl: company?.legal_representative_signature_url
        },
        {
          enabled: company?.enable_delegated_signature === true,
          dni: company?.delegated_representative_dni,
          name: company?.delegated_representative,
          position: company?.delegated_representative_position || 'Gerente Operativo',
          signatureUrl: company?.delegated_representative_signature_url
        }
      ].filter(signer => signer.enabled && userDni && String(signer.dni || '').trim() === userDni);

      const isAuthorizedSignature = update => authorizedSigners.some(signer =>
        signer.signatureUrl === update.digital_signature_url &&
        signer.name === update.digital_signature_name &&
        signer.position === update.digital_signature_position
      );

      if (signatureUpdates.some(update => !isAuthorizedSignature(update))) {
        return res.status(403).json({ error: 'El usuario no corresponde al firmante seleccionado' });
      }
    }

    const result = await prisma.$transaction(async db => {
      const latest = await withOvertime100(db, "payslip", await db.payslip.findMany({ where: { id: { in: ids } } }));
      if (latest.length !== ids.length) throw Object.assign(new Error('Una o más boletas no existen'), { status: 404 });
      if (latest.some(p => !canAccessEmployee(req, p.employee_id))) {
        throw Object.assign(new Error('Acceso denegado al empleado'), { status: 403 });
      }
      const byId = new Map(latest.map(p => [p.id, p]));
      for (const patch of updates) {
        guardDisbursementUpdate(byId.get(patch.id), patch);
        guardVacationAdvanceUpdate(byId.get(patch.id), patch);
        if (byId.get(patch.id)?.calculation_summary?.medical_subsidy && Object.hasOwn(patch, 'calculation_summary') && !patch.calculation_summary?.medical_subsidy) {
          throw Object.assign(new Error('No se puede eliminar el detalle médico de una boleta'), { status: 409 });
        }
      }
      await validateMedicalPayroll(db, updates.map(p => ({ ...byId.get(p.id), ...p })));
      await validateOvertimePaymentPolicy(db, updates.map(p => ({ ...byId.get(p.id), ...p })));
      const result = [];
      for (const { id, ...data } of updates) {
        if (changesLoanSchedule(data)) await revertLoanInstallments(db, [id]);
        const updated = await db.payslip.update({ where: { id }, data: stripOvertime100(stripDisbursementAmount(data)) });
        await saveOvertime100(db, "payslip", updated, data);
        if (changesLoanSchedule(data)) await applyLoanInstallments(db, [updated]);
        result.push(updated);
      }
      return result;
    }, { isolationLevel: 'Serializable' });

    res.json({ success: true, data: exposePayslipDisbursement(await withOvertime100(prisma, "payslip", result)) });
  } catch (error) {
    res.status(error.code === 'P2034' ? 409 : error.status || 500).json({ error: error.code === 'P2034' ? 'Los datos cambiaron. Actualice e intente nuevamente.' : error.message });
  }
};

export const remove = async (req, res) => {
  try {
    const current = await prisma.payslip.findUnique({
      where: { id: req.params.id }
    });

    if (!current) return res.status(404).json({ error: 'Payslip not found' });
    if (!canAccessEmployee(req, current.employee_id)) {
      return res.status(403).json({ error: 'Acceso denegado al empleado' });
    }

    await prisma.$transaction(async db => {
      const latestRow = await db.payslip.findUnique({ where: { id: req.params.id } });
      const latest = latestRow ? (await withOvertime100(db, "payslip", [latestRow]))[0] : null;
      if (!latest || !canAccessEmployee(req, latest.employee_id)) throw Object.assign(new Error('Acceso denegado a la boleta'), { status: 403 });
      await releaseVacationAdvances(db, [latest]);
      await releaseLoanDisbursements(db, [latest]);
      await revertLoanInstallments(db, [req.params.id]);
      await db.payslip.delete({ where: { id: req.params.id } });
    }, { isolationLevel: "Serializable" });

    res.status(204).send();

  } catch (error) {
    res.status(error.code === 'P2034' ? 409 : error.status || 500).json({ error: error.message });
  }
};

export const filter = async (req, res) => {
  try {

    const desc = true;
    const field = 'id';
    const filters = req.body || {};
    const scopeWhere = employeeScopeWhere(req);

    const payslips = await MODEL.findMany({
      where: {
        ...filters,
        ...scopeWhere,
      },
      orderBy: { [field]: desc ? 'desc' : 'asc' }
    });

    res.json(exposePayslipDisbursement(await withOvertime100(prisma, "payslip", payslips)));

  } catch (error) {
    console.error('Error filtrando payslips', error);
    res.status(500).json({ error: error.message });
  }
};

const controller = {
  overtimeEligibility,
  getAll,
  getById,
  create,
  bulkCreate,
  update,
  bulkUpdate,
  delete: remove,
  filter
}

export default controller

import prisma from "../../config/prisma.js";

import { generate24HexId } from '../../utils/idGenerator.js'

const MODEL = prisma.payslip;
const MAX_PAYROLL_AMOUNT = 999999999999.99;
const NUMERIC_FIELDS = [
  'worked_days',
  'non_worked_days',
  'subsidized_days',
  'regular_hours',
  'overtime_hours',
  'base_salary',
  'family_allowance',
  'overtime_pay',
  'bonuses',
  'commissions',
  'other_income',
  'total_income',
  'pension_deduction',
  'health_insurance',
  'income_tax',
  'tardiness_discount',
  'absence_discount',
  'loan_deduction',
  'advance_deduction',
  'other_deductions',
  'total_deductions',
  'net_pay',
];

const parseFiniteAmount = (value, field, index = null) => {
  const amount = Number(value || 0);
  if (!Number.isFinite(amount) || Math.abs(amount) > MAX_PAYROLL_AMOUNT) {
    const prefix = index === null ? '' : `Registro ${index + 1}: `;
    throw new Error(`${prefix}${field} tiene un monto inválido (${value})`);
  }
  return Math.round(amount * 100) / 100;
};

const sanitizePayslipAmounts = (payload, index = null, { includeMissing = true } = {}) => {
  const sanitized = { ...payload };
  NUMERIC_FIELDS.forEach(field => {
    if (!includeMissing && !Object.prototype.hasOwnProperty.call(payload, field)) return;
    sanitized[field] = parseFiniteAmount(payload[field], field, index);
  });
  return sanitized;
};

export const getAll = async (req, res) => {
  try {

    const desc = true;
    const sortField = 'id'

    const payslips = await MODEL.findMany({
      orderBy: { [sortField]: desc ? 'desc' : 'asc' },
    });

    res.json(payslips);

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

    res.json(payslip);

  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

export const create = async (req, res) => {
  try {

    const payslip = await prisma.payslip.create({
      data: sanitizePayslipAmounts(req.body)
    });

    res.status(201).json(payslip);

  } catch (error) {
    res.status(400).json({ error: error.message });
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

    const formattedPayslips = payslips.map((rawPayslip, index) => {
      const p = sanitizePayslipAmounts(rawPayslip, index);

      let paymentDate = null;

      if (p.payment_date) {
        const d = new Date(p.payment_date);
        if (!isNaN(d.getTime())) paymentDate = d;
      }

      return {
        id: generate24HexId(),
        created_date: new Date(),
        updated_date: new Date(),
        created_by: p.created_by || "system",
        employee_id: p.employee_id || null,
        period: p.period || null,
        month: p.month ? Number(p.month) : null,
        year: p.year ? Number(p.year) : null,
        payroll_type: p.payroll_type || null,
        payroll_number: p.payroll_number || null,
        advance_payment_id: p.advance_payment_id || null,
        worked_days: p.worked_days,
        non_worked_days: p.non_worked_days,
        subsidized_days: p.subsidized_days,
        regular_hours: p.regular_hours,
        overtime_hours: p.overtime_hours,
        base_salary: p.base_salary,
        family_allowance: p.family_allowance,
        overtime_pay: p.overtime_pay,
        bonuses: p.bonuses,
        commissions: p.commissions,
        other_income: p.other_income,
        total_income: p.total_income,
        pension_deduction: p.pension_deduction,
        health_insurance: p.health_insurance,
        income_tax: p.income_tax,
        tardiness_discount: p.tardiness_discount,
        absence_discount: p.absence_discount,
        loan_deduction: p.loan_deduction,
        advance_deduction: p.advance_deduction,
        other_deductions: p.other_deductions,
        total_deductions: p.total_deductions,
        net_pay: p.net_pay,
        payment_date: paymentDate,
        pdf_url: p.pdf_url || null,
        status: p.status || "generated",
        notes: p.notes || null,
        created_by_id: p.created_by_id || null,
        is_sample: p.is_sample || false
      };

    });

    console.log("registros a insertar:", formattedPayslips.length);

    const chunkSize = 50;

    for (let i = 0; i < formattedPayslips.length; i += chunkSize) {

      const chunk = formattedPayslips.slice(i, i + chunkSize);

      console.log(`insertando chunk ${i} - ${i + chunk.length}`);

      await prisma.payslip.createMany({
        data: chunk,
        skipDuplicates: true
      });

    }

    console.log("bulkCreate terminado");

    const result = await prisma.payslip.findMany({
      where: {
        payroll_number: formattedPayslips[0].payroll_number
      }
    });

    res.json({
      success: true,
      message: "Payslips creados correctamente",
      data: result
    });

  } catch (error) {

    console.error("Error en bulkCreate:", error);

    res.status(400).json({
      success: false,
      message: error.message,
      data: []
    });
  }
};

export const update = async (req, res) => {
  try {

    const payslip = await prisma.payslip.update({
      where: { id: req.params.id },
      data: sanitizePayslipAmounts(req.body, null, { includeMissing: false })
    });

    res.json(payslip);

  } catch (error) {
    res.status(400).json({ error: error.message });
  }
};

export const remove = async (req, res) => {
  try {

    await prisma.payslip.delete({
      where: { id: req.params.id }
    });

    res.status(204).send();

  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

export const filter = async (req, res) => {
  try {

    const desc = true;
    const field = 'id';

    const payslips = await MODEL.findMany({
      orderBy: { [field]: desc ? 'desc' : 'asc' }
    });

    res.json(payslips);

  } catch (error) {
    console.error('Error filtrando payslips', error);
    res.status(500).json({ error: error.message });
  }
};

const controller = {
  getAll,
  getById,
  create,
  bulkCreate,
  update,
  delete: remove,
  filter
}

export default controller

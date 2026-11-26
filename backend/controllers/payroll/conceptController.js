import { splitConceptMetadata, enrichConceptMetadata, saveConceptMetadata, validateCatalogChange } from "../../services/loanConceptMetadata.js";
import prisma from "../../config/prisma.js";
import { generate24HexId } from '../../utils/idGenerator.js';

export const getAll = async (req, res) => {
  try {
    const concepts = await prisma.payroll_concept.findMany({
      // orderBy: { code: 'asc' }
      orderBy: { created_date: 'asc' }
    });
    res.json(await enrichConceptMetadata(prisma, "payroll_concept", concepts));
  } catch (error) {
    res.status(error.code === "P2034" ? 409 : error.status || 500).json({ error: error.message });
  }
};

export const getById =  async (req, res) => {
  try {
    const concept = await prisma.payroll_concept.findUnique({
      where: { id: req.params.id }
    });
    if (!concept) return res.status(404).json({ error: 'Concept not found' });
    res.json(await enrichConceptMetadata(prisma, "payroll_concept", concept));
  } catch (error) {
    res.status(error.code === "P2034" ? 409 : error.status || 500).json({ error: error.message });
  }
};

export const create = async (req, res) => {
  try {
    const { id, ...body } = req.body;
    const { data, metadata } = splitConceptMetadata('payroll_concept', body);
    const concept = await prisma.$transaction(async db => {
      await validateCatalogChange(db, body);
      const created = await db.payroll_concept.create({ data: { id: generate24HexId(), ...data } });
      await saveConceptMetadata(db, 'payroll_concept', created.id, metadata);
      return created;
    }, { isolationLevel: 'Serializable' });
    res.status(201).json(await enrichConceptMetadata(prisma, "payroll_concept", concept));
  } catch (error) {
    res.status(error.code === "P2034" ? 409 : error.status || 500).json({ error: error.message });
  }
};

export const update = async (req, res) => {
  try {
    const { data, metadata } = splitConceptMetadata('payroll_concept', req.body);
    const concept = await prisma.$transaction(async db => {
      const current = await enrichConceptMetadata(db, 'payroll_concept', await db.payroll_concept.findUnique({ where: { id: req.params.id } }));
      if (!current) throw Object.assign(new Error('Concept not found'), { status: 404 });
      await validateCatalogChange(db, { ...current, ...req.body }, current.id);
      const updated = await db.payroll_concept.update({ where: { id: current.id }, data });
      await saveConceptMetadata(db, 'payroll_concept', current.id, metadata);
      return updated;
    }, { isolationLevel: 'Serializable' });
    res.json(await enrichConceptMetadata(prisma, "payroll_concept", concept));
  } catch (error) {
    res.status(error.code === "P2034" ? 409 : error.status || 500).json({ error: error.message });
  }
};

export const remove = async (req, res) => {
  try {
    await prisma.payroll_concept.delete({
      where: { id: req.params.id }
    });
    res.status(204).send();
  } catch (error) {
    res.status(error.code === "P2034" ? 409 : error.status || 500).json({ error: error.message });
  }
};

export const filter = async (req, res) => {
  try {
    const filters = req.body || {};
    const {
      status,    // ?status=Activo
      code,      // ?code=ABC (contains)
      sort = '-created_date'  // Hereda patrón company_info
    } = req.query;

    const desc = sort.startsWith('-');
    const field = sort.replace('-', '');

    const concepts = await prisma.payroll_concept.findMany({
      where: {
        ...(status && { status }),
        ...(code && { code: { contains: code, mode: 'insensitive' } }), // Búsqueda parcial
        ...(filters.employee_id && { employee_id: filters.employee_id }),
        ...(filters.month != null && { month: Number(filters.month) }),
        ...(filters.year != null && { year: Number(filters.year) }),
      },
      orderBy: {
        [field]: desc ? 'desc' : 'asc'
      }
    });

    res.json(await enrichConceptMetadata(prisma, "payroll_concept", concepts));
  } catch (error) {
    console.error('Error filtering payroll concepts:', error);
    res.status(error.code === "P2034" ? 409 : error.status || 500).json({ error: error.message });
  }
};

const controller = {
  getAll,
  getById,
  create,
  update,
  delete: remove, // aquí sí usamos la clave "delete"
  filter,
}

export default controller

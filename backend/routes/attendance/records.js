import express from 'express';
import * as distribution from '../../controllers/attendance/overtimeDistributionController.js';
const router = express.Router();
import { correctVacationWeekends } from '../../controllers/attendance/vacationWeekendController.js';
import controller from '../../controllers/attendance/recordController.js';
import { authenticateToken } from '../../middleware/auth.js';
import {
  attachEmployeeScope,
  loadAccessContext,
  requireAnyPermission,
} from '../../middleware/authorization.js';

const VIEW_PERMISSIONS = [
  'attendance.view_all',
  'attendance.view_department',
  'attendance.view_own',
  'attendance.approve_edits',
  'attendance.approve_compensations',
  'attendance.manage',
];

router.use(authenticateToken, loadAccessContext);

router.get('/:id/overtime-distribution', requireAnyPermission(...VIEW_PERMISSIONS), attachEmployeeScope(...VIEW_PERMISSIONS), distribution.get);
router.put('/:id/overtime-distribution', requireAnyPermission('attendance.approve_incidents', 'attendance.manage'), attachEmployeeScope('attendance.approve_incidents', 'attendance.manage'), distribution.put);

router.get('/', requireAnyPermission(...VIEW_PERMISSIONS), attachEmployeeScope(...VIEW_PERMISSIONS), controller.getAll);
router.get('/:id', requireAnyPermission(...VIEW_PERMISSIONS), attachEmployeeScope(...VIEW_PERMISSIONS), controller.getById);
router.post('/', requireAnyPermission('attendance.edit', 'attendance.manage'), attachEmployeeScope('attendance.edit', 'attendance.manage'), controller.create);
router.put('/:id', requireAnyPermission('attendance.edit', 'attendance.approve_compensations', 'attendance.manage'), attachEmployeeScope('attendance.edit', 'attendance.approve_compensations', 'attendance.manage'), controller.update);
router.delete('/:id', requireAnyPermission('attendance.edit', 'attendance.manage'), attachEmployeeScope('attendance.edit', 'attendance.manage'), controller.delete);
router.post('/corregir-vacaciones-fin-de-semana', requireAnyPermission('attendance.edit', 'attendance.manage'), attachEmployeeScope('attendance.edit', 'attendance.manage'), correctVacationWeekends);
router.post('/filter', requireAnyPermission(...VIEW_PERMISSIONS), attachEmployeeScope(...VIEW_PERMISSIONS), controller.filter);

export default router

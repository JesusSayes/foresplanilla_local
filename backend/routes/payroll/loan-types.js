import express from 'express';
const router = express.Router();
import controller from '../../controllers/payroll/loanTypeController.js';
import { authenticateToken } from '../../middleware/auth.js';

import { loadAccessContext, requireAnyPermission } from '../../middleware/authorization.js';

router.use(authenticateToken, loadAccessContext);
const manage = requireAnyPermission('system.admin', 'loans.manage');

router.get('/', controller.getAll);
router.get('/:id', controller.getById);
router.post('/', manage, controller.create);
router.put('/:id', manage, controller.update);
router.delete('/:id', manage, controller.delete);
router.post('/filter', controller.filter);

export default router;

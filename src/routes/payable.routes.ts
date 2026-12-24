import { Router } from 'express';
import { PayableController } from '../controllers/PayableController.js';
import { authenticateToken, authorizeRole } from '../middleware/auth.js';

// Payables (contas a pagar): purchase installments by month. Financial data: admin/manager only.
const router = Router();
const controller = new PayableController();

router.use(authenticateToken);
router.use(authorizeRole('admin', 'manager'));

router.get('/', (req, res) => controller.list(req, res));

export { router as payableRoutes };

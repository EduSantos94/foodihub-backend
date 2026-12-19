import { Router } from 'express';
import { ReceivableController } from '../controllers/ReceivableController.js';
import { authenticateToken, authorizeRole } from '../middleware/auth.js';

// Receivables (aiqfome weekly payouts + card machine settlements). Financial data: admin/manager only.
const router = Router();
const controller = new ReceivableController();

router.use(authenticateToken);
router.use(authorizeRole('admin', 'manager'));

router.get('/', (req, res) => controller.listReceivables(req, res));
router.get('/aiqfome-weeks', (req, res) => controller.listAiqfomeWeeks(req, res));
router.post('/aiqfome-payouts', (req, res) => controller.createPayout(req, res));
router.put('/aiqfome-payouts/:id', (req, res) => controller.updatePayout(req, res));
router.delete('/aiqfome-payouts/:id', (req, res) => controller.removePayout(req, res));

export { router as receivableRoutes };

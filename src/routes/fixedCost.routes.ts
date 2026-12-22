import { Router } from 'express';
import { FixedCostController } from '../controllers/FixedCostController.js';
import { authenticateToken, authorizeRole } from '../middleware/auth.js';

// Monthly fixed costs (gas, rent, labor) that the profit report subtracts. Financial data: admin/manager only.
const router = Router();
const controller = new FixedCostController();

router.use(authenticateToken);
router.use(authorizeRole('admin', 'manager'));

router.get('/', (req, res) => controller.list(req, res));
router.post('/', (req, res) => controller.create(req, res));
router.put('/:id', (req, res) => controller.update(req, res));
router.delete('/:id', (req, res) => controller.remove(req, res));

export { router as fixedCostRoutes };

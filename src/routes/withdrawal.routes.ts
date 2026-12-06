import express, { Router } from 'express';
import { WithdrawalController } from '../controllers/WithdrawalController.js';
import { importHandler } from '../controllers/importHandler.js';
import { authenticateToken, authorizeRole } from '../middleware/auth.js';
import { WithdrawalService } from '../services/WithdrawalService.js';

// Owner withdrawals (pró-labore): money the owners take out of the store. Financial data: admin/manager only.
const router = Router();
const controller = new WithdrawalController();
const service = new WithdrawalService();

router.use(authenticateToken);
router.use(authorizeRole('admin', 'manager'));

router.get('/', (req, res) => controller.list(req, res));
router.post('/', (req, res) => controller.create(req, res));
// Import from a spreadsheet (already read and mapped by the frontend). The bigger body limit applies here only.
router.post(
  '/import',
  express.json({ limit: '5mb' }),
  importHandler((storeId, body) =>
    service.importWithdrawals(storeId, body.rows, { dry_run: body.dry_run === true, default_date: typeof body.default_date === 'string' ? body.default_date : undefined })
  )
);
router.delete('/import/:batchId', (req, res) => controller.undoImport(req, res));
router.get('/:id', (req, res) => controller.get(req, res));
router.put('/:id', (req, res) => controller.update(req, res));
router.delete('/:id', (req, res) => controller.remove(req, res));

export { router as withdrawalRoutes };

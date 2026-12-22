import { Router } from 'express';
import { StoreController } from '../controllers/StoreController.js';
import { authenticateToken, requirePlatformAdmin } from '../middleware/auth.js';

const router = Router();
const controller = new StoreController();

// Access history across stores (support access and the changes made inside each store): platform administrators only
router.use(authenticateToken, requirePlatformAdmin);

/**
 * GET /api/admin/audit-logs?page=&limit=&search=&store_id=
 * Newest first, with the store and the person's name
 */
router.get('/', (req, res) => controller.listAuditLogs(req, res));

export default router;

import { Router } from 'express';
import { StoreController } from '../controllers/StoreController.js';
import { authenticateToken, requirePlatformAdmin } from '../middleware/auth.js';

const router = Router();
const controller = new StoreController();

// Store management across tenants: platform administrators only
router.use(authenticateToken, requirePlatformAdmin);

router.get('/', (req, res) => controller.listStores(req, res));
// Support access ("entrar na loja"); /exit stays before the /:id routes
router.post('/exit', (req, res) => controller.exitStore(req, res));
router.post('/:id/enter', (req, res) => controller.enterStore(req, res));
router.put('/:id', (req, res) => controller.updateStore(req, res));
router.patch('/:id/activate', (req, res) => controller.activateStore(req, res));
router.patch('/:id/deactivate', (req, res) => controller.deactivateStore(req, res));
router.delete('/:id', (req, res) => controller.deleteStore(req, res));

export default router;

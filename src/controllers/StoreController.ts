import { Request, Response } from 'express';
import { searchParam } from '../utils/search.js';
import { StoreService } from '../services/StoreService.js';
import { AuthService } from '../services/AuthService.js';
import { AuditAction } from '../database/models/AuditLogModel.js';
import { recordAudit } from '../middleware/audit.js';
import { UpdateStoreRequest } from '../types/index.js';
import { invalidateAuthCache } from '../middleware/auth.js';
import { pick } from '../utils/pick.js';
import { isUuid } from '../utils/uuid.js';

// A store admin edits contact data and the card machine settings; the CNPJ and the active flag are not theirs to change.
const OWN_STORE_FIELDS = [
  'name', 'email', 'phone', 'address', 'city', 'state', 'zip_code', 'country',
  'card_debit_days', 'card_debit_fee_percent', 'card_credit_days', 'card_credit_fee_percent',
] as const;
const ANY_STORE_FIELDS = [...OWN_STORE_FIELDS, 'document'] as const;
/** The user's own store, also while a platform admin is inside another one. */
const homeStoreId = (req: Request) => (req as any).user.acting_as?.home_store_id ?? (req as any).user.store_id;

export class StoreController {
  private storeService: StoreService;
  private authService: AuthService;

  constructor() {
    this.storeService = new StoreService();
    this.authService = new AuthService();
  }

  /** Support access: a platform admin gets a 2 h token as admin of another store. Logged, never told to the store. */
  async enterStore(req: Request, res: Response): Promise<void> {
    try {
      const result = await this.authService.enterStore((req as any).user, req.params.id);
      const storeId = result.user.acting_as!.store_id;
      await recordAudit(req, {
        action: AuditAction.LOGIN, entity_type: 'support_access', entity_id: storeId, store_id: storeId,
        description: 'Platform administrator entered the store',
      });
      res.json({ success: true, data: result, message: 'Entered the store' });
    } catch (error) {
      this.handleError(error, res);
    }
  }

  async exitStore(req: Request, res: Response): Promise<void> {
    try {
      const result = await this.authService.exitStore((req as any).user);
      await recordAudit(req, {
        action: AuditAction.LOGOUT, entity_type: 'support_access', entity_id: (req as any).user.store_id,
        description: 'Platform administrator left the store',
      });
      res.json({ success: true, data: result, message: 'Back to your store' });
    } catch (error) {
      this.handleError(error, res);
    }
  }

  async getStore(req: Request, res: Response): Promise<void> {
    try {
      const { id } = req.params;
      const store = await this.storeService.getStoreById(id);
      res.json({
        success: true,
        data: store,
      });
    } catch (error) {
      this.handleError(error, res);
    }
  }

  async updateStore(req: Request, res: Response): Promise<void> {
    try {
      const { id } = req.params;
      const isAdminRoute = req.baseUrl.startsWith('/api/admin/');
      const data: UpdateStoreRequest = pick(req.body as UpdateStoreRequest, isAdminRoute ? ANY_STORE_FIELDS : OWN_STORE_FIELDS);
      const store = await this.storeService.updateStore(id, data);
      res.json({
        success: true,
        data: store,
        message: 'Store updated successfully',
      });
    } catch (error) {
      this.handleError(error, res);
    }
  }

  async getMyStore(req: Request, res: Response): Promise<void> {
    try {
      const storeId = (req as any).user.store_id;
      const store = await this.storeService.getStoreById(storeId);
      res.json({
        success: true,
        data: {
          data: [store],
          pagination: { page: 1, limit: 1, total: 1, total_pages: 1 },
        },
      });
    } catch (error) {
      this.handleError(error, res);
    }
  }

  async listStores(req: Request, res: Response): Promise<void> {
    try {
      const result = await this.storeService.listStores({
        page: req.query.page ? parseInt(req.query.page as string) : 1,
        limit: req.query.limit ? Math.min(parseInt(req.query.limit as string), 100) : 10,
        search: searchParam(req.query.search),
      });
      res.json({ success: true, ...result });
    } catch (error) {
      this.handleError(error, res);
    }
  }

  /** Platform access history; `?store_id=` narrows it to one store (an invalid id lists nothing). */
  async listAuditLogs(req: Request, res: Response): Promise<void> {
    try {
      const storeId = req.query.store_id;
      if (storeId !== undefined && !isUuid(storeId)) {
        res.json({ success: true, data: [], pagination: { page: 1, limit: 10, total: 0, total_pages: 0 } });
        return;
      }
      const result = await this.storeService.listAuditLogs({
        page: req.query.page ? parseInt(req.query.page as string) : 1,
        limit: req.query.limit ? Math.min(parseInt(req.query.limit as string), 100) : 10,
        search: searchParam(req.query.search),
        store_id: storeId as string | undefined,
      });
      res.json({ success: true, ...result });
    } catch (error) {
      this.handleError(error, res);
    }
  }

  async activateStore(req: Request, res: Response): Promise<void> {
    try {
      const store = await this.storeService.activateStore(req.params.id);
      invalidateAuthCache();
      res.json({ success: true, data: store, message: 'Store activated successfully' });
    } catch (error) {
      this.handleError(error, res);
    }
  }

  async deactivateStore(req: Request, res: Response): Promise<void> {
    try {
      const { id } = req.params;
      if (id === homeStoreId(req)) throw new Error('You cannot deactivate your own store');
      const store = await this.storeService.deactivateStore(id);
      invalidateAuthCache();
      res.json({
        success: true,
        data: store,
        message: 'Store deactivated successfully',
      });
    } catch (error) {
      this.handleError(error, res);
    }
  }

  async deleteStore(req: Request, res: Response): Promise<void> {
    try {
      const { id } = req.params;
      if (id === homeStoreId(req)) throw new Error('You cannot delete your own store');
      await this.storeService.softDeleteStore(id);
      invalidateAuthCache();
      res.json({
        success: true,
        message: 'Store deleted successfully',
      });
    } catch (error) {
      this.handleError(error, res);
    }
  }

  private handleError(error: any, res: Response): void {
    const message = error.message || 'Internal server error';
    const status = message.includes('not found') ? 404 : 400;

    res.status(status).json({
      success: false,
      error: message,
      status_code: status,
      timestamp: new Date(),
    });
  }
}

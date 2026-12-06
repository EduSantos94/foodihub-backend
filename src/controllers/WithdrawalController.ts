import { Request, Response } from 'express';
import { searchParam } from '../utils/search.js';
import { WithdrawalService } from '../services/WithdrawalService.js';

/** Owner withdrawals (pró-labore). The routes already require admin/manager. */
export class WithdrawalController {
  private service = new WithdrawalService();

  async list(req: Request, res: Response): Promise<void> {
    try {
      const { page, limit, from, to, search } = req.query as Record<string, string | undefined>;
      const result = await this.service.list((req as any).user.store_id, { page: Number(page) || 1, limit: Number(limit) || 10, from, to, search: searchParam(search) });
      res.json({ success: true, data: result.data, pagination: result.pagination, total_amount: result.total_amount });
    } catch (error) {
      this.handleError(error, res);
    }
  }

  async get(req: Request, res: Response): Promise<void> {
    try {
      res.json({ success: true, data: await this.service.get(req.params.id, (req as any).user.store_id) });
    } catch (error) {
      this.handleError(error, res);
    }
  }

  async create(req: Request, res: Response): Promise<void> {
    try {
      const user = (req as any).user;
      const data = await this.service.create(user.store_id, user.id ?? user.userId, req.body);
      res.status(201).json({ success: true, data, message: 'Withdrawal created' });
    } catch (error) {
      this.handleError(error, res);
    }
  }

  async update(req: Request, res: Response): Promise<void> {
    try {
      const data = await this.service.update(req.params.id, (req as any).user.store_id, req.body);
      res.json({ success: true, data, message: 'Withdrawal updated' });
    } catch (error) {
      this.handleError(error, res);
    }
  }

  async remove(req: Request, res: Response): Promise<void> {
    try {
      await this.service.remove(req.params.id, (req as any).user.store_id);
      res.json({ success: true, message: 'Withdrawal deleted' });
    } catch (error) {
      this.handleError(error, res);
    }
  }

  async undoImport(req: Request, res: Response): Promise<void> {
    try {
      const data = await this.service.undoImport((req as any).user.store_id, req.params.batchId);
      res.json({ success: true, data, message: 'Import undone' });
    } catch (error) {
      this.handleError(error, res);
    }
  }

  private handleError(error: any, res: Response): void {
    const message = error.message || 'Internal server error';
    const status = message.includes('not found') ? 404 : 400;
    res.status(status).json({ success: false, error: message, status_code: status, timestamp: new Date() });
  }
}

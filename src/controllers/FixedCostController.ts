import { Request, Response } from 'express';
import { searchParam } from '../utils/search.js';
import { FixedCostService } from '../services/FixedCostService.js';

/** Monthly fixed costs (gas, rent, labor). The routes already require admin/manager. */
export class FixedCostController {
  private service = new FixedCostService();

  async list(req: Request, res: Response): Promise<void> {
    try {
      const { page, limit, search } = req.query as Record<string, string | undefined>;
      const result = await this.service.list((req as any).user.store_id, { page: Number(page) || 1, limit: Number(limit) || 10, search: searchParam(search) });
      res.json({ success: true, data: result.data, pagination: result.pagination, summary: result.summary });
    } catch (error) {
      this.handleError(error, res);
    }
  }

  async create(req: Request, res: Response): Promise<void> {
    try {
      const data = await this.service.create((req as any).user.store_id, req.body);
      res.status(201).json({ success: true, data, message: 'Fixed cost created' });
    } catch (error) {
      this.handleError(error, res);
    }
  }

  async update(req: Request, res: Response): Promise<void> {
    try {
      const data = await this.service.update(req.params.id, (req as any).user.store_id, req.body);
      res.json({ success: true, data, message: 'Fixed cost updated' });
    } catch (error) {
      this.handleError(error, res);
    }
  }

  async remove(req: Request, res: Response): Promise<void> {
    try {
      await this.service.remove(req.params.id, (req as any).user.store_id);
      res.json({ success: true, message: 'Fixed cost deleted' });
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

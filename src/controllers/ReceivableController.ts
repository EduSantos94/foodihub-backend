import { Request, Response } from 'express';
import { ReceivableService } from '../services/ReceivableService.js';

/** Receivables: aiqfome weekly payouts and card machine settlements. The routes already require admin/manager. */
export class ReceivableController {
  private service = new ReceivableService();

  async listAiqfomeWeeks(req: Request, res: Response): Promise<void> {
    try {
      const { from, to } = req.query as Record<string, string | undefined>;
      res.json({ success: true, data: await this.service.listAiqfomeWeeks((req as any).user.store_id, { from, to }) });
    } catch (error) {
      this.handleError(error, res);
    }
  }

  async listReceivables(req: Request, res: Response): Promise<void> {
    try {
      const { from, to } = req.query as Record<string, string | undefined>;
      res.json({ success: true, data: await this.service.listReceivables((req as any).user.store_id, { from, to }) });
    } catch (error) {
      this.handleError(error, res);
    }
  }

  async createPayout(req: Request, res: Response): Promise<void> {
    try {
      const user = (req as any).user;
      const data = await this.service.createPayout(user.store_id, user.id ?? user.userId, req.body);
      res.status(201).json({ success: true, data, message: 'Payout registered' });
    } catch (error) {
      this.handleError(error, res);
    }
  }

  async updatePayout(req: Request, res: Response): Promise<void> {
    try {
      const data = await this.service.updatePayout(req.params.id, (req as any).user.store_id, req.body);
      res.json({ success: true, data, message: 'Payout updated' });
    } catch (error) {
      this.handleError(error, res);
    }
  }

  async removePayout(req: Request, res: Response): Promise<void> {
    try {
      await this.service.removePayout(req.params.id, (req as any).user.store_id);
      res.json({ success: true, message: 'Payout deleted' });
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

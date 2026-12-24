import { Request, Response } from 'express';
import { PayableService } from '../services/PayableService.js';

/** Payables (contas a pagar). The routes already require admin/manager. */
export class PayableController {
  private service = new PayableService();

  async list(req: Request, res: Response): Promise<void> {
    try {
      const { month, overdue } = req.query as Record<string, string | undefined>;
      res.json({ success: true, data: await this.service.listPayables((req as any).user.store_id, { month, overdue }) });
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

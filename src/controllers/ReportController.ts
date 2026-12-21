import { Request, Response } from 'express';
import { ReportService } from '../services/ReportService.js';

export class ReportController {
  private reportService = new ReportService();

  async overview(req: Request, res: Response): Promise<void> {
    try {
      const storeId = (req as any).user.store_id;
      const data = await this.reportService.overview(storeId);
      res.json({ success: true, data });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        error: error.message || 'Internal server error',
        status_code: 500,
        timestamp: new Date(),
      });
    }
  }

  /** Estimated profit of a period; a bad period answers 400. */
  async profit(req: Request, res: Response): Promise<void> {
    try {
      const { from, to } = req.query as Record<string, string | undefined>;
      res.json({ success: true, data: await this.reportService.profit((req as any).user.store_id, { from, to }) });
    } catch (error: any) {
      const message = error.message || 'Internal server error';
      const status = message.includes('not found') ? 404 : 400;
      res.status(status).json({ success: false, error: message, status_code: status, timestamp: new Date() });
    }
  }
}

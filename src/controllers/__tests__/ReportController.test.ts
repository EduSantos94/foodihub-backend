import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ReportController } from '../ReportController.js';

vi.mock('../../services/ReportService.js');

describe('ReportController', () => {
  let controller: ReportController;
  let service: any;
  let res: any;

  beforeEach(() => {
    service = { profit: vi.fn() };
    controller = new ReportController();
    (controller as any).reportService = service;
    res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
  });

  it('passes the period and the store from the token to the service', async () => {
    service.profit.mockResolvedValue({ from: '2026-12-01' });
    await controller.profit({ user: { store_id: 'store-1' }, query: { from: '01/12/2026', to: '2026-12-21', store_id: 'other' } } as any, res);
    expect(service.profit).toHaveBeenCalledWith('store-1', { from: '01/12/2026', to: '2026-12-21' });
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { from: '2026-12-01' } });
  });

  it.each(['from must not be after to', 'Period too long (max 366 days)', 'from and to must be dates (DD/MM/AAAA or YYYY-MM-DD)'])(
    'answers 400 for "%s"',
    async (message) => {
      service.profit.mockRejectedValue(new Error(message));
      await controller.profit({ user: { store_id: 'store-1' }, query: {} } as any, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: false, error: message, status_code: 400 }));
    }
  );
});

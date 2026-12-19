import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ReceivableService } from '../ReceivableService.js';
import { createDataSource } from '../../database/connection.js';

vi.mock('../../database/connection.js', () => ({ createDataSource: vi.fn() }));

const STORE = 'store-1';
const PAYOUT_ID = '11111111-1111-4111-8111-111111111111';

describe('ReceivableService', () => {
  let service: ReceivableService;
  let repo: any;
  let query: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    repo = {
      findOne: vi.fn().mockResolvedValue(null),
      create: vi.fn((v) => v),
      save: vi.fn(async (v) => ({ id: PAYOUT_ID, notes: null, ...v })),
      update: vi.fn(),
      delete: vi.fn(),
    };
    query = vi.fn().mockResolvedValue([]);
    (createDataSource as any).mockResolvedValue({ query, getRepository: () => repo });
    service = new ReceivableService();
  });

  describe('createPayout', () => {
    it('accepts DD/MM/AAAA, rounds the amount and records it for the aiqfome week of the store', async () => {
      const r = await service.createPayout(STORE, 'user-1', { week_start: '13/12/2026', paid_on: '23/12/2026', amount: -4.567, notes: '  ajuste ' });
      expect(r).toEqual({ id: PAYOUT_ID, week_start: '2026-12-13', paid_on: '2026-12-23', amount: -4.57, notes: 'ajuste' });
      expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ store_id: STORE, origin: 'aiqfome', created_by: 'user-1' }));
    });

    it.each([
      [{ week_start: '2026-12-14', paid_on: '2026-12-23', amount: 1 }, 'week_start must be a Sunday'],
      [{ paid_on: '2026-12-23', amount: 1 }, 'week_start must be a date'],
      [{ week_start: '2026-12-13', paid_on: 'amanhã', amount: 1 }, 'paid_on must be a date'],
      [{ week_start: '2026-12-13', paid_on: '2026-12-23', amount: '10' }, 'amount must be a number'],
      [{ week_start: '2026-12-13', paid_on: '2026-12-23', amount: Infinity }, 'amount must be a number'],
      [{ week_start: '2026-12-13', paid_on: '2026-12-23' }, 'amount must be a number'],
    ])('rejects %j', async (body, message) => {
      await expect(service.createPayout(STORE, undefined, body as any)).rejects.toThrow(message);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('rejects a second payout for the same week', async () => {
      repo.findOne.mockResolvedValue({ id: PAYOUT_ID });
      await expect(service.createPayout(STORE, undefined, { week_start: '2026-12-13', paid_on: '2026-12-23', amount: 1 })).rejects.toThrow('A payout is already registered for this week');
      repo.findOne.mockResolvedValue(null);
      repo.save.mockRejectedValue(Object.assign(new Error('duplicate key'), { code: '23505' }));
      await expect(service.createPayout(STORE, undefined, { week_start: '2026-12-13', paid_on: '2026-12-23', amount: 1 })).rejects.toThrow('A payout is already registered for this week');
    });
  });

  describe('updatePayout / removePayout', () => {
    it('answers not found for a bad id or a payout of another store', async () => {
      await expect(service.updatePayout('abc', STORE, { amount: 1 })).rejects.toThrow('Payout not found');
      await expect(service.removePayout(PAYOUT_ID, STORE)).rejects.toThrow('Payout not found');
      expect(repo.findOne).toHaveBeenCalledWith({ where: { id: PAYOUT_ID, store_id: STORE } });
      expect(repo.delete).not.toHaveBeenCalled();
    });

    it('changes only paid_on, amount and notes', async () => {
      repo.findOne.mockResolvedValue({ id: PAYOUT_ID, week_start: '2026-12-13', paid_on: '2026-12-23', amount: '10.00', notes: null });
      await service.updatePayout(PAYOUT_ID, STORE, { amount: 12, week_start: '2026-12-06', store_id: 'other' } as any);
      expect(repo.update).toHaveBeenCalledWith({ id: PAYOUT_ID, store_id: STORE }, { amount: 12, updated_at: expect.any(Date) });
    });
  });

  describe('lists', () => {
    it('rejects bad or reversed periods before querying', async () => {
      await expect(service.listAiqfomeWeeks(STORE, { from: 'xx' })).rejects.toThrow('from and to must be dates');
      await expect(service.listReceivables(STORE, { from: '2026-12-20', to: '2026-12-01' })).rejects.toThrow('from must not be after to');
      expect(query).not.toHaveBeenCalled();
    });

    it('converts numerics, sorts by date then source and sums the totals', async () => {
      query.mockImplementation(async (sql: string) =>
        sql.includes('payment_method')
          ? [{ date: '2026-12-21', source: 'credit_card', count: 3, gross: '120.00', fee: '3.60' }]
          : [{ date: '2026-12-21', week_start: '2026-12-07', count: '5', expected: '-10.50', late: true }]
      );
      const r = await service.listReceivables(STORE, { from: '2026-12-19', to: '31/12/2026' });
      expect(r).toEqual({
        from: '2026-12-19',
        to: '2026-12-31',
        entries: [
          { date: '2026-12-21', source: 'aiqfome', week_start: '2026-12-07', count: 5, gross: -10.5, fee: 0, net: -10.5, late: true },
          { date: '2026-12-21', source: 'credit_card', count: 3, gross: 120, fee: 3.6, net: 116.4 },
        ],
        totals: { aiqfome: -10.5, debit_card: 0, credit_card: 116.4, total: 105.9 },
      });
      for (const call of query.mock.calls) expect(call[1][0]).toBe(STORE);
    });
  });
});

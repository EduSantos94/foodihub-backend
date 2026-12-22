import { describe, it, expect, vi, beforeEach } from 'vitest';
import { FixedCostService, validate } from '../FixedCostService.js';

vi.mock('../../database/connection.js', () => ({ createDataSource: vi.fn() }));

const ID = '33333333-3333-4333-8333-333333333333';
const row = { id: ID, store_id: 'store-1', name: 'Gás', monthly_amount: '180.50', active: true, created_at: new Date(), updated_at: new Date() };

describe('FixedCostService', () => {
  let service: FixedCostService;
  let q: any;

  beforeEach(() => {
    service = new FixedCostService();
    q = {
      list: vi.fn().mockResolvedValue([[row], 1]),
      monthlyTotal: vi.fn().mockResolvedValue(2180.5),
      find: vi.fn().mockResolvedValue(row),
      create: vi.fn(async (d) => ({ ...row, ...d })),
      update: vi.fn(async (_id, _s, d) => ({ ...row, ...d })),
      delete: vi.fn(),
    };
    (service as any).queries = q;
  });

  it('lists with pagination, search and the monthly total of the active ones', async () => {
    const r = await service.list('store-1', { page: 2, limit: 5, search: 'gas' });
    expect(q.list).toHaveBeenCalledWith('store-1', 5, 5, 'gas');
    expect(r.data).toEqual([{ id: ID, name: 'Gás', monthly_amount: 180.5, active: true, created_at: row.created_at, updated_at: row.updated_at }]);
    expect(r.pagination).toEqual({ page: 2, limit: 5, total: 1, total_pages: 1 });
    expect(r.summary).toEqual({ monthly_total: 2180.5 });
  });

  it('creates in the token store, trimmed and active by default; ignores other fields', async () => {
    await service.create('store-1', { name: '  Aluguel ', monthly_amount: 2000, store_id: 'other', id: 'x' } as any);
    expect(q.create).toHaveBeenCalledWith({ name: 'Aluguel', monthly_amount: 2000, active: true, store_id: 'store-1' });
  });

  it('updates only name, monthly_amount and active', async () => {
    await service.update(ID, 'store-1', { active: false, store_id: 'other' } as any);
    expect(q.update).toHaveBeenCalledWith(ID, 'store-1', { active: false });
  });

  it('another store (or a bad id) is not found', async () => {
    q.find.mockResolvedValue(null);
    await expect(service.update(ID, 'store-2', { active: false })).rejects.toThrow('Fixed cost not found');
    await expect(service.remove(ID, 'store-2')).rejects.toThrow('Fixed cost not found');
    await expect(service.remove('nope', 'store-1')).rejects.toThrow('Fixed cost not found');
    expect(q.delete).not.toHaveBeenCalled();
  });

  it('deletes', async () => {
    await service.remove(ID, 'store-1');
    expect(q.delete).toHaveBeenCalledWith(ID, 'store-1');
  });

  describe('validate', () => {
    const amountError = 'monthly_amount must be a number of at least 0 with up to 2 decimals';
    it.each([
      [{ monthly_amount: 10 }, 'name is required'],
      [{ name: '   ', monthly_amount: 10 }, 'name is required'],
      [{ name: 'x'.repeat(101), monthly_amount: 10 }, 'name must have at most 100 characters'],
      [{ name: 'Gás' }, amountError],
      [{ name: 'Gás', monthly_amount: -1 }, amountError],
      [{ name: 'Gás', monthly_amount: 10.555 }, amountError],
      [{ name: 'Gás', monthly_amount: '10' }, amountError],
      [{ name: 'Gás', monthly_amount: 10, active: 'yes' }, 'active must be true or false'],
    ])('rejects %j on create', (data, message) => {
      expect(() => validate(data as any, true)).toThrow(message);
    });

    it('accepts 0 and cents; on update only checks what was sent', () => {
      expect(validate({ name: 'Mão de obra', monthly_amount: 0 }, true)).toEqual({ name: 'Mão de obra', monthly_amount: 0 });
      expect(validate({ name: 'Gás', monthly_amount: 0.1 + 0.2 }, true).monthly_amount).toBe(0.3);
      expect(validate({ monthly_amount: 1234.56 }, false)).toEqual({ monthly_amount: 1234.56 });
      expect(validate({}, false)).toEqual({});
    });
  });
});

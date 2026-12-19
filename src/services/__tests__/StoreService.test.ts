import { describe, it, expect, vi, beforeEach } from 'vitest';
import { StoreService } from '../StoreService.js';
import { createDataSource } from '../../database/connection.js';

vi.mock('../../database/connection.js', () => ({ createDataSource: vi.fn() }));

describe('StoreService.updateStore', () => {
  let repo: any;

  beforeEach(() => {
    vi.clearAllMocks();
    repo = {
      findOne: vi.fn().mockResolvedValue({ id: 'store-1', name: 'Loja', active: true, card_debit_days: 1, card_debit_fee_percent: '0.00', card_credit_days: 30, card_credit_fee_percent: '0.00' }),
      save: vi.fn(async (s) => s),
    };
    (createDataSource as any).mockResolvedValue({ getRepository: () => repo });
  });

  it.each([
    [{ card_debit_days: -1 }, 'card_debit_days must be a whole number from 0 to 365'],
    [{ card_credit_days: 366 }, 'card_credit_days must be a whole number from 0 to 365'],
    [{ card_credit_days: 2.5 }, 'card_credit_days must be a whole number from 0 to 365'],
    [{ card_debit_fee_percent: '2' }, 'card_debit_fee_percent must be a number from 0 to 100'],
    [{ card_credit_fee_percent: 100.01 }, 'card_credit_fee_percent must be a number from 0 to 100'],
  ])('rejects %j', async (body, message) => {
    await expect(new StoreService().updateStore('store-1', body as any)).rejects.toThrow(message);
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('saves the card settings as numbers and ignores fields that are not editable', async () => {
    const r = await new StoreService().updateStore('store-1', { name: 'Nova', card_debit_days: 0, card_credit_fee_percent: 3.456, active: false, id: 'x' } as any);
    expect(r).toMatchObject({ id: 'store-1', name: 'Nova', active: true, card_debit_days: 0, card_debit_fee_percent: 0, card_credit_days: 30, card_credit_fee_percent: 3.46 });
  });
});

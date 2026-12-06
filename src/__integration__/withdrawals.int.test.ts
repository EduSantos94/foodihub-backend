import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { RUN, createTestStore, TestStore } from './helpers.js';
import { WithdrawalService } from '../services/WithdrawalService.js';

describe.skipIf(!RUN)('owner withdrawals / pró-labore (real database)', () => {
  let t: TestStore;
  let otherStoreId: string;
  const service = new WithdrawalService();

  beforeAll(async () => {
    t = await createTestStore('withdrawals');
    otherStoreId = (await t.ds.query("INSERT INTO stores(name, email, document) VALUES ('outra', $1, $2) RETURNING id", [`wd-other-${Date.now()}@int-test.local`, String(Date.now()).slice(-14)]))[0].id;
  });
  beforeEach(async () => {
    await t.ds.query('DELETE FROM owner_withdrawals WHERE store_id IN ($1, $2)', [t.storeId, otherStoreId]);
  });
  afterAll(async () => {
    await t?.ds.query('DELETE FROM stores WHERE id = $1', [otherStoreId]);
    await t?.cleanup();
  });

  it('creates, lists with the period total, updates and deletes', async () => {
    const a = await service.create(t.storeId, undefined, { withdrawn_on: '14/04/2026', description: 'Distribuição de lucro', category: 'Empresa', amount: 330 });
    expect(a).toMatchObject({ withdrawn_on: '2026-04-14', amount: 330, category: 'Empresa' });
    await service.create(t.storeId, undefined, { withdrawn_on: '2026-05-11', description: 'Distribuição de lucro', amount: 1300 });

    const all = await service.list(t.storeId, {});
    expect(all.data.map((w) => w.withdrawn_on)).toEqual(['2026-05-11', '2026-04-14']);
    expect(all.total_amount).toBe(1630);
    expect((await service.list(t.storeId, { from: '01/05/2026', to: '31/05/2026' })).total_amount).toBe(1300);

    expect((await service.update(a.id, t.storeId, { amount: 300.5, notes: 'ajuste' })).amount).toBe(300.5);
    await expect(service.update(a.id, t.storeId, { amount: -1 })).rejects.toThrow('amount must be');
    await service.remove(a.id, t.storeId);
    expect((await service.list(t.storeId, {})).pagination.total).toBe(1);
  });

  it('another store cannot see, change or delete it', async () => {
    const a = await service.create(t.storeId, undefined, { withdrawn_on: '2026-04-14', description: 'x', amount: 10 });
    await expect(service.get(a.id, otherStoreId)).rejects.toThrow('not found');
    await expect(service.update(a.id, otherStoreId, { amount: 1 })).rejects.toThrow('not found');
    await expect(service.remove(a.id, otherStoreId)).rejects.toThrow('not found');
    expect((await service.list(otherStoreId, {})).total_amount).toBe(0);
  });

  it('imports with a default date for rows without one, and undo removes the batch', async () => {
    const dry = await service.importWithdrawals(t.storeId, [{ description: 'Distribuição de lucro', amount: '120' }], { dry_run: true, default_date: '01/12/2025' });
    expect(dry).toMatchObject({ dry_run: true, created: 1 });
    expect((await service.list(t.storeId, {})).pagination.total).toBe(0);

    const r = await service.importWithdrawals(
      t.storeId,
      [{ row: 2, description: 'Distribuição de lucro', amount: '120' }, { row: 3, date: '14/02/2026', category: 'Farmacia', description: 'Remedio', amount: '86,92' }, { row: 4, amount: '5' }],
      { default_date: '01/12/2025' }
    );
    expect(r).toMatchObject({ created: 2, errors: 1, records: 2 });
    expect(r.problems.find((p) => p.row === 4)?.error).toBe('description_missing');
    expect((await service.list(t.storeId, {})).total_amount).toBe(206.92);

    await expect(service.undoImport(otherStoreId, r.batch_id!)).rejects.toThrow('not found');
    expect(await service.undoImport(t.storeId, r.batch_id!)).toEqual({ deleted: 2 });
  });
});

import { readFileSync } from 'fs';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { RUN, createTestStore, TestStore } from './helpers.js';
import { PurchaseService } from '../services/PurchaseService.js';
import { PayableService } from '../services/PayableService.js';
import { SaleService } from '../services/SaleService.js';
import { ReceivableService } from '../services/ReceivableService.js';
import { addMonthsKeepingDay } from '../services/installments.js';
import { addDays, today as brasiliaToday } from '../services/period.js';

const MIGRATION = new URL('../database/migrations/031_installments.sql', import.meta.url);

describe.skipIf(!RUN)('installments: purchases (contas a pagar) and credit card sales (real database)', () => {
  let t: TestStore;
  let otherStoreId: string;
  let supplierId: string;
  let supplyId: string;
  let today: string;
  const purchases = new PurchaseService();
  const payables = new PayableService();
  const sales = new SaleService();
  const receivables = new ReceivableService();

  const buy = (data: Record<string, unknown>) =>
    purchases.createPurchase(t.storeId, { supplier_id: supplierId, purchase_date: today, items: [{ supply_id: supplyId, quantity: 2, unit_price: 50 }], ...data } as any);

  beforeAll(async () => {
    t = await createTestStore('installments');
    otherStoreId = (await t.ds.query("INSERT INTO stores(name, email, document) VALUES ('outra', $1, $2) RETURNING id", [`inst-other-${Date.now()}@int-test.local`, String(Date.now()).slice(-14)]))[0].id;
    supplierId = (await t.ds.query("INSERT INTO suppliers(store_id, name) VALUES ($1, 'Distribuidora Fictícia') RETURNING id", [t.storeId]))[0].id;
    supplyId = (await t.ds.query("INSERT INTO supplies(store_id, name, unit_measure, amount) VALUES ($1, 'Farinha fictícia', 'kg', 0) RETURNING id", [t.storeId]))[0].id;
    today = brasiliaToday();
  });
  afterAll(async () => {
    // purchase_items -> supplies is RESTRICT, so purchases go before the store
    await t?.ds.query('DELETE FROM purchases WHERE store_id = $1', [t.storeId]);
    await t?.ds.query('DELETE FROM stores WHERE id = $1', [otherStoreId]);
    await t?.cleanup();
  });

  it('a 12x purchase gets 12 monthly installments that add up to the total to pay', async () => {
    const p = await buy({ installments: { count: 12, first_due_date: today, total_amount: 1000.05 } });
    expect(p).toMatchObject({ total_amount: 100, payment_status: 'pending', paid_amount: 0 });
    expect(p.installments).toHaveLength(12);
    expect(p.installments![0]).toMatchObject({ number: 1, due_date: today, amount: 83.42, paid_at: null });
    expect(p.installments![11]).toMatchObject({ number: 12, due_date: addMonthsKeepingDay(today, 11), amount: 83.33 });
    expect(Math.round(p.installments!.reduce((s, i) => s + i.amount, 0) * 100)).toBe(100005);
    expect(Number((await t.ds.query('SELECT amount FROM supplies WHERE id = $1', [supplyId]))[0].amount)).toBe(2);

    // Without installments: one, for the items total, due on the purchase date; born paid → paid on the purchase date
    const single = await buy({ payment_status: 'paid' });
    expect(single).toMatchObject({ payment_status: 'paid', paid_amount: 100 });
    expect(single.installments).toEqual([{ id: expect.any(String), number: 1, due_date: today, amount: 100, paid_at: today }]);
    await purchases.deletePurchase(single.id, t.storeId);
  });

  it('paying installments derives the purchase status; PUT paid/pending pays or reopens them all', async () => {
    const p = await buy({ installments: { count: 3, first_due_date: today } });
    const [first] = p.installments!;
    const paid = await purchases.updateInstallment(p.id, first.id, t.storeId, { paid: true, paid_at: today });
    expect(paid).toMatchObject({ id: first.id, paid_at: today, amount: 33.34 });
    expect(await purchases.getPurchase(p.id, t.storeId)).toMatchObject({ payment_status: 'partial', paid_amount: 33.34 });
    const listed = (await purchases.listPurchases(t.storeId, { page: 1, limit: 50 })).data.find((x) => x.id === p.id);
    expect(listed).toMatchObject({ id: p.id, installments_count: 3, paid_installments: 1 });

    const yesterday = addDays(today, -1);
    const all = await purchases.updatePurchase(p.id, t.storeId, { payment_status: 'paid', paid_amount: 1, payment_date: yesterday });
    expect(all).toMatchObject({ payment_status: 'paid', paid_amount: 100, payment_date: today }); // the latest paid_at
    const got = await purchases.getPurchase(p.id, t.storeId);
    expect(got.installments!.map((i) => i.paid_at)).toEqual([today, yesterday, yesterday]); // the one already paid keeps its day

    expect(await purchases.updatePurchase(p.id, t.storeId, { payment_status: 'pending' })).toMatchObject({ payment_status: 'pending', paid_amount: 0, payment_date: null });
    await expect(purchases.updatePurchase(p.id, t.storeId, { payment_status: 'cancelled' })).rejects.toThrow('payment_status must be paid or pending');

    // Another store cannot see or change it
    await expect(purchases.updateInstallment(p.id, first.id, otherStoreId, { paid: true })).rejects.toThrow('Installment not found');
    await expect(purchases.updateInstallment(p.id, p.installments![1].id.replace(/.$/, '0'), t.storeId, { paid: true })).rejects.toThrow('Installment not found');
    await purchases.deletePurchase(p.id, t.storeId);
  });

  it('lists payables by month and the overdue ones', async () => {
    // the 12x purchase of the first test is still there; add one overdue, due 40 days ago (outside the 12 months)
    const late = await buy({ installments: { count: 1, first_due_date: addDays(today, -40), total_amount: 50 } });
    const r = await payables.listPayables(t.storeId, {});
    expect(r.month).toBe(today.slice(0, 7));
    expect(r.overdue).toBe(false);
    expect(r.summary.overdue).toEqual({ total: 50, count: 1 });
    expect(r.summary.months).toHaveLength(12);
    expect(r.summary.months[0]).toEqual({ month: today.slice(0, 7), total: 83.42, open: 83.42, paid: 0, count: 1 });
    expect(r.summary.months[11]).toMatchObject({ month: addMonthsKeepingDay(today, 11).slice(0, 7), total: 83.33, count: 1 });
    expect(r.items).toEqual([
      expect.objectContaining({ number: 1, count: 12, due_date: today, amount: 83.42, paid_at: null, status: 'open', supplier_name: 'Distribuidora Fictícia', purchase_label: expect.stringMatching(/^#/) }),
    ]);

    const overdue = await payables.listPayables(t.storeId, { overdue: 'true' });
    expect(overdue.items).toEqual([expect.objectContaining({ purchase_id: late.id, number: 1, count: 1, amount: 50, status: 'overdue' })]);
    const past = await payables.listPayables(t.storeId, { month: addDays(today, -40).slice(0, 7) });
    expect(past.items.map((i) => i.purchase_id)).toContain(late.id);

    await purchases.updateInstallment(late.id, late.installments![0].id, t.storeId, { paid: true });
    expect((await payables.listPayables(t.storeId, {})).summary.overdue).toEqual({ total: 0, count: 0 });

    // a cancelled purchase (they come from the spreadsheet import) is not owed: neither overdue nor in its month
    const before = await payables.listPayables(t.storeId, {});
    for (const due of [addDays(today, -40), today]) {
      const cancelled = await buy({ installments: { count: 1, first_due_date: due, total_amount: 70 } });
      await t.ds.query("UPDATE purchases SET payment_status = 'cancelled' WHERE id = $1", [cancelled.id]);
    }
    expect(await payables.listPayables(t.storeId, {})).toEqual(before);
    expect((await payables.listPayables(t.storeId, { overdue: 'true' })).items).toEqual([]);

    const other = await payables.listPayables(otherStoreId, { overdue: 'true' });
    expect(other.items).toEqual([]);
    expect(other.summary.months.every((m) => m.count === 0)).toBe(true);
    await expect(payables.listPayables(t.storeId, { month: '2027-13' })).rejects.toThrow('month must be YYYY-MM');
  });

  it('a credit sale in 3x becomes 3 receivables, 30 days apart', async () => {
    await t.ds.query('UPDATE stores SET card_credit_days = 30, card_credit_fee_percent = 3 WHERE id = $1', [t.storeId]);
    const productId = (await t.ds.query("INSERT INTO products(store_id, name, price, amount) VALUES ($1, 'Bolo fictício', 10, 5) RETURNING id", [t.storeId]))[0].id;
    const sale = await sales.createSale(t.storeId, undefined, { payment_method: 'credit_card', installments: 3, items: [{ product_id: productId, quantity: 1 }] });
    expect(sale.installments).toBe(3);
    await sales.updateSale(sale.id, t.storeId, { payment_status: 'paid' });
    await expect(sales.createSale(t.storeId, undefined, { payment_method: 'pix', installments: 2, items: [{ product_id: productId, quantity: 1 }] })).rejects.toThrow(
      'installments above 1 are only for credit card'
    );

    // paid_at is stamped in UTC like every timestamp (utils/utcTimezone.ts), so its Brasília day is today's
    const [{ drift }] = await t.ds.query("SELECT abs(extract(epoch FROM paid_at - (NOW() AT TIME ZONE 'UTC'))) AS drift FROM sales WHERE id = $1", [sale.id]);
    expect(Number(drift)).toBeLessThan(60);
    const day = brasiliaToday();
    const r = await receivables.listReceivables(t.storeId, { from: day, to: addDays(day, 100) });
    expect(r.entries).toEqual([
      { date: addDays(day, 30), source: 'credit_card', count: 1, gross: 3.34, fee: 0.1, net: 3.24 },
      { date: addDays(day, 60), source: 'credit_card', count: 1, gross: 3.33, fee: 0.1, net: 3.23 },
      { date: addDays(day, 90), source: 'credit_card', count: 1, gross: 3.33, fee: 0.1, net: 3.23 },
    ]);
    // Switching to another method brings it back to 1x
    expect((await sales.updateSale(sale.id, t.storeId, { payment_method: 'debit_card' })).installments).toBe(1);
  });

  it('migration 031 backfills one installment per old purchase and changes nothing when run again', async () => {
    const [old] = await t.ds.query(
      "INSERT INTO purchases(store_id, supplier_id, purchase_date, total_amount, paid_amount, payment_status, payment_date) VALUES ($1, $2, '2026-03-01', 70, 70, 'paid', '2026-03-05') RETURNING id",
      [t.storeId, supplierId]
    );
    const [open] = await t.ds.query("INSERT INTO purchases(store_id, supplier_id, purchase_date, total_amount) VALUES ($1, $2, '2026-03-02', 30) RETURNING id", [t.storeId, supplierId]);
    const rows = async () => t.ds.query("SELECT purchase_id, number, to_char(due_date, 'YYYY-MM-DD') AS due_date, amount, to_char(paid_at, 'YYYY-MM-DD') AS paid_at FROM purchase_installments WHERE purchase_id = ANY($1::uuid[]) ORDER BY due_date", [[old.id, open.id]]);
    const sql = readFileSync(MIGRATION, 'utf8');
    await t.ds.query(sql);
    const once = await rows();
    expect(once).toEqual([
      { purchase_id: old.id, number: 1, due_date: '2026-03-01', amount: '70.00', paid_at: '2026-03-05' },
      { purchase_id: open.id, number: 1, due_date: '2026-03-02', amount: '30.00', paid_at: null },
    ]);
    await t.ds.query(sql);
    expect(await rows()).toEqual(once);
  });

  it('the purchases history import gives each purchase one installment', async () => {
    const result = await purchases.importPurchaseHistory(t.storeId, [
      { row: 2, date: '10/02/2026', supplier: 'Distribuidora Fictícia', item: 'Açúcar', total: '40,00', status: 'pago' },
      { row: 3, date: '11/02/2026', supplier: 'Distribuidora Fictícia', item: 'Sal', total: '15,00', status: 'a pagar' },
    ]);
    const rows = await t.ds.query(
      `SELECT p.payment_status, i.amount, to_char(i.paid_at, 'YYYY-MM-DD') AS paid_at FROM purchases p
         JOIN purchase_installments i ON i.purchase_id = p.id WHERE p.store_id = $1 AND p.import_batch_id = $2 ORDER BY p.purchase_date`,
      [t.storeId, result.batch_id]
    );
    expect(rows).toEqual([
      { payment_status: 'paid', amount: '40.00', paid_at: '2026-02-10' },
      { payment_status: 'pending', amount: '15.00', paid_at: null },
    ]);
  });
});

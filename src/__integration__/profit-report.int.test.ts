import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { RUN, createTestStore, TestStore } from './helpers.js';
import { ReportService } from '../services/ReportService.js';
import { toUtcTimestamp } from '../services/importCommon.js';

describe.skipIf(!RUN)('profit report: revenue, cost snapshot, aiqfome commission and card fees (real database)', () => {
  let t: TestStore;
  let otherStoreId: string;
  let integrationId: string;
  let cake: string;
  let brownie: string;
  const service = new ReportService();

  type Item = { product: string; qty: number; total: number; cost: number | null; name?: string };

  /** One sale at a Brasília time (stored in UTC, like the imports do), with its items and optionally its aiqfome money. */
  const sale = async (
    storeId: string,
    at: string,
    s: { total: number; method: string; status?: string },
    items: Item[] = [],
    aiqfome?: { fee: number; customerPaid: number; paidOnline: boolean }
  ) => {
    const [date, time] = at.split(' ');
    const ts = toUtcTimestamp({ date, time: `${time}:00` });
    const status = s.status ?? 'delivered';
    const paid = status === 'cancelled' ? 'cancelled' : 'paid';
    const [row] = await t.ds.query(
      `INSERT INTO sales(store_id, sale_date, subtotal, total_amount, status, payment_method, payment_status, paid_at)
       VALUES ($1, $2, $3, $3, $4, $5, $6, $7) RETURNING id`,
      [storeId, ts, s.total, status, s.method, paid, paid === 'paid' ? ts : null]
    );
    for (const i of items) {
      await t.ds.query(
        `INSERT INTO sale_items(sale_id, product_id, product_name, quantity, unit_price, total_price, unit_cost)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [row.id, i.product, i.name ?? null, i.qty, i.total / i.qty, i.total, i.cost]
      );
    }
    if (aiqfome) {
      await t.ds.query(
        `INSERT INTO sale_integrations(sale_id, integration_id, origin, external_id, platform_fee, net_amount, customer_paid, paid_online)
         VALUES ($1, $2, 'aiqfome', $3, $4, $5, $6, $7)`,
        [row.id, integrationId, `ext-${Math.random().toString(36).slice(2, 10)}`, aiqfome.fee, s.total - aiqfome.fee, aiqfome.customerPaid, aiqfome.paidOnline]
      );
    }
  };

  beforeAll(async () => {
    t = await createTestStore('profit');
    otherStoreId = (await t.ds.query("INSERT INTO stores(name, email, document) VALUES ('outra', $1, $2) RETURNING id", [`pf-other-${Date.now()}@int-test.local`, String(Date.now()).slice(-14)]))[0].id;
    await t.ds.query('UPDATE stores SET card_debit_fee_percent = 2, card_credit_fee_percent = 3 WHERE id = $1', [t.storeId]);
    integrationId = (await t.ds.query("INSERT INTO integrations(store_id, name, type) VALUES ($1, 'aiqfome', 'aiqfome') RETURNING id", [t.storeId]))[0].id;
    cake = (await t.ds.query("INSERT INTO products(store_id, name, price, amount) VALUES ($1, 'Bolo de pote teste', 20, 0) RETURNING id", [t.storeId]))[0].id;
    brownie = (await t.ds.query("INSERT INTO products(store_id, name, price, amount) VALUES ($1, 'Brownie renomeado', 20, 0) RETURNING id", [t.storeId]))[0].id;
    const other = (await t.ds.query("INSERT INTO products(store_id, name, price, amount) VALUES ($1, 'Pudim alheio', 10, 0) RETURNING id", [otherStoreId]))[0].id;

    // November 2026
    await sale(t.storeId, '2026-11-05 12:00', { total: 60, method: 'cash' }, [{ product: cake, qty: 3, total: 60, cost: 6.5 }]);
    // credit card (3%): the brownie has no ficha técnica, and its profit (80) is above the cake's
    await sale(t.storeId, '2026-11-10 15:00', { total: 100, method: 'credit_card' }, [
      { product: cake, qty: 1, total: 20, cost: 6.5 },
      { product: brownie, qty: 4, total: 80, cost: null, name: 'Brownie de chocolate' },
    ]);
    // cancelled aiqfome order: out of revenue and cost, but its commission counts
    await sale(t.storeId, '2026-11-12 19:00', { total: 40, method: 'pix', status: 'cancelled' }, [{ product: cake, qty: 2, total: 40, cost: 6.5 }], { fee: 5.53, customerPaid: 0, paidOnline: true });
    // aiqfome order without items, paid by debit card on delivery (2% of what the customer paid)
    await sale(t.storeId, '2026-11-20 20:00', { total: 45, method: 'debit_card' }, [], { fee: 6.75, customerPaid: 47, paidOnline: false });
    // 23:30 in Brasília on the last day (already December in UTC)
    await sale(t.storeId, '2026-11-30 23:30', { total: 25, method: 'pix' }, [{ product: cake, qty: 1, total: 25, cost: 6.5 }]);
    // December in Brasília
    await sale(t.storeId, '2026-12-01 00:30', { total: 100, method: 'cash' });
    // August
    await sale(t.storeId, '2026-08-15 12:00', { total: 30, method: 'cash' }, [{ product: brownie, qty: 1, total: 30, cost: null }]);
    // Another store
    await sale(otherStoreId, '2026-11-10 12:00', { total: 999, method: 'credit_card' }, [{ product: other, qty: 1, total: 999, cost: 1 }]);
  });
  afterAll(async () => {
    await t?.ds.query('DELETE FROM sales WHERE store_id = $1', [otherStoreId]);
    await t?.ds.query('DELETE FROM stores WHERE id = $1', [otherStoreId]);
    await t?.cleanup();
  });

  it('computes the profit of the period with the cost snapshot, the aiqfome commission and the card fees', async () => {
    const r = await service.profit(t.storeId, { from: '01/11/2026', to: '2026-11-30' });
    expect([r.from, r.to]).toEqual(['2026-11-01', '2026-11-30']);
    expect(r.summary).toEqual({
      sales: 4,
      revenue: 230,
      cost: 32.5, // 5 cakes × 6.50 (the cancelled order's 2 are left out)
      revenue_with_cost: 105,
      revenue_without_cost: 125, // brownies (80) + aiqfome order without items (45)
      marketplace_fees: 12.28, // 5.53 (cancelled) + 6.75
      card_fees: 3.94, // 100 × 3% + 47 × 2%
      profit: 181.28,
      margin_percent: 78.82,
      products_margin_percent: 69.05,
      // no fixed costs registered
      fixed_costs: 0,
      fixed_costs_monthly: 0,
      profit_after_fixed: 181.28,
    });
  });

  it('lists the products with a cost first, with the latest name snapshot or the current name', async () => {
    const r = await service.profit(t.storeId, { from: '2026-11-01', to: '2026-11-30' });
    expect(r.by_product).toEqual([
      { product_id: cake, name: 'Bolo de pote teste', quantity: 5, revenue: 105, cost: 32.5, profit: 72.5, margin_percent: 69.05, has_cost: true },
      { product_id: brownie, name: 'Brownie de chocolate', quantity: 4, revenue: 80, cost: 0, profit: 80, margin_percent: 100, has_cost: false },
    ]);
  });

  it('returns the 6 months ending in the month of to, with zero rows for months without sales', async () => {
    const r = await service.profit(t.storeId, { from: '2026-11-01', to: '2026-11-30' });
    expect(r.by_month).toEqual([
      { month: '2026-06', revenue: 0, cost: 0, fees: 0, profit: 0, fixed_costs: 0, profit_after_fixed: 0 },
      { month: '2026-07', revenue: 0, cost: 0, fees: 0, profit: 0, fixed_costs: 0, profit_after_fixed: 0 },
      { month: '2026-08', revenue: 30, cost: 0, fees: 0, profit: 30, fixed_costs: 0, profit_after_fixed: 30 },
      { month: '2026-09', revenue: 0, cost: 0, fees: 0, profit: 0, fixed_costs: 0, profit_after_fixed: 0 },
      { month: '2026-10', revenue: 0, cost: 0, fees: 0, profit: 0, fixed_costs: 0, profit_after_fixed: 0 },
      { month: '2026-11', revenue: 230, cost: 32.5, fees: 16.22, profit: 181.28, fixed_costs: 0, profit_after_fixed: 181.28 },
    ]);
  });

  it('puts a sale at 23:30 in Brasília on the day it happened', async () => {
    const last = await service.profit(t.storeId, { from: '30/11/2026', to: '30/11/2026' });
    expect(last.summary).toMatchObject({ sales: 1, revenue: 25, cost: 6.5 });
    const next = await service.profit(t.storeId, { from: '2026-12-01', to: '2026-12-01' });
    expect(next.summary).toMatchObject({ sales: 1, revenue: 100, revenue_without_cost: 100 });
    expect(next.by_month.at(-1)).toEqual({ month: '2026-12', revenue: 100, cost: 0, fees: 0, profit: 100, fixed_costs: 0, profit_after_fixed: 100 });
  });

  it('keeps each store to its own sales', async () => {
    const other = await service.profit(otherStoreId, { from: '2026-11-01', to: '2026-11-30' });
    expect(other.summary).toMatchObject({ sales: 1, revenue: 999, cost: 1, marketplace_fees: 0, card_fees: 0 });
    expect(other.by_product.map((p) => p.name)).toEqual(['Pudim alheio']);

    const empty = await service.profit(t.storeId, { from: '2026-01-01', to: '2026-01-31' });
    expect(empty.summary).toMatchObject({ sales: 0, revenue: 0, profit: 0, margin_percent: null, products_margin_percent: null });
    expect(empty.by_product).toEqual([]);
  });

  it('rejects a bad period', async () => {
    await expect(service.profit(t.storeId, { from: '2026-11-30', to: '2026-11-01' })).rejects.toThrow('from must not be after to');
    await expect(service.profit(t.storeId, { from: '2025-01-01', to: '2026-11-30' })).rejects.toThrow('Period too long (max 366 days)');
  });
});

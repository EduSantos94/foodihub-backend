import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { RUN, createTestStore, TestStore } from './helpers.js';
import { ProductService } from '../services/ProductService.js';
import { SaleService } from '../services/SaleService.js';
import { FixedCostService } from '../services/FixedCostService.js';
import { ReportService } from '../services/ReportService.js';

describe.skipIf(!RUN)('ficha técnica 2: production, recipe by size and fixed costs (real database)', () => {
  let t: TestStore;
  let otherStoreId: string;
  let supplierId: string;
  let flour: string;
  let egg: string;
  let cookie: string;
  let plain: string;
  let sizeG: string;
  const products = new ProductService();
  const sales = new SaleService();
  const fixed = new FixedCostService();

  const stock = async (id: string) => Number((await t.ds.query('SELECT amount FROM supplies WHERE id = $1', [id]))[0].amount);
  const addSupply = async (name: string, amount: number, unitPrice: number) => {
    const id = (await t.ds.query("INSERT INTO supplies(store_id, name, unit_measure, amount) VALUES ($1, $2, 'kg', $3) RETURNING id", [t.storeId, name, amount]))[0].id;
    const [p] = await t.ds.query("INSERT INTO purchases(store_id, supplier_id, purchase_date, total_amount) VALUES ($1, $2, '2026-01-05', $3) RETURNING id", [t.storeId, supplierId, unitPrice]);
    await t.ds.query('INSERT INTO purchase_items(purchase_id, supply_id, quantity, unit_price, total_price) VALUES ($1, $2, 1, $3, $3)', [p.id, id, unitPrice]);
    return id;
  };

  beforeAll(async () => {
    t = await createTestStore('production');
    otherStoreId = (await t.ds.query("INSERT INTO stores(name, email, document) VALUES ('outra', $1, $2) RETURNING id", [`pd-other-${Date.now()}@int-test.local`, String(Date.now()).slice(-14)]))[0].id;
    supplierId = (await t.ds.query("INSERT INTO suppliers(store_id, name) VALUES ($1, 'Fornecedor fictício') RETURNING id", [t.storeId]))[0].id;
    flour = await addSupply('Farinha teste', 10, 10);
    egg = await addSupply('Ovo teste', 5, 0.5);
    cookie = (await t.ds.query("INSERT INTO products(store_id, name, price, amount) VALUES ($1, 'Cookie fictício', 10, 0) RETURNING id", [t.storeId]))[0].id;
    plain = (await t.ds.query("INSERT INTO products(store_id, name, price, amount) VALUES ($1, 'Bala sem ficha', 1, 3) RETURNING id", [t.storeId]))[0].id;
    await products.setRecipe(cookie, t.storeId, { items: [{ supply_id: flour, quantity: 0.1 }, { supply_id: egg, quantity: 1 }] });
    sizeG = (await products.addSize(cookie, t.storeId, { name: 'G', recipe_factor: 1.5 })).id;
    await products.addSize(cookie, t.storeId, { name: 'P', recipe_factor: 0.5 });
  });
  afterAll(async () => {
    await t?.ds.query('DELETE FROM purchases WHERE store_id = $1', [t.storeId]);
    await t?.ds.query('DELETE FROM product_supplies WHERE store_id = $1', [t.storeId]);
    await t?.ds.query('DELETE FROM stores WHERE id = $1', [otherStoreId]);
    await t?.cleanup();
  });

  it('the recipe shows the cost of each active size (cost × factor)', async () => {
    const r = await products.getRecipe(cookie, t.storeId);
    expect(r.cost).toBe(1.5);
    expect(r.size_costs.map((s) => [s.name, s.recipe_factor, s.cost])).toEqual([['P', 0.5, 0.75], ['G', 1.5, 2.25]]);
  });

  it('a production adds to the product and takes recipe × factor × quantity from the supplies, down to 0', async () => {
    // G (×1.5) × 4: flour 0.6 of 10, egg 6 of 5 (runs out)
    const r = await products.registerProduction(cookie, t.storeId, { quantity: 4, product_size_id: sizeG });
    expect(r.product.amount).toBe(4);
    expect(r.has_recipe).toBe(true);
    expect(r.supplies.map((s) => [s.supply_name, s.used, s.amount, s.ran_out])).toEqual([['Farinha teste', 0.6, 9.4, false], ['Ovo teste', 6, 0, true]]);
    expect([await stock(flour), await stock(egg)]).toEqual([9.4, 0]);

    // no size: factor 1
    await products.registerProduction(cookie, t.storeId, { quantity: 2 });
    expect(await stock(flour)).toBe(9.2);
    expect((await products.getProduct(cookie, t.storeId)).amount).toBe(6);
  });

  it('without a recipe only the product changes; another store or size is not found', async () => {
    const r = await products.registerProduction(plain, t.storeId, { quantity: 7 });
    expect(r).toMatchObject({ has_recipe: false, supplies: [], product: { amount: 10 } });
    expect(await stock(flour)).toBe(9.2);
    await expect(products.registerProduction(cookie, otherStoreId, { quantity: 1 })).rejects.toThrow('Product not found');
    const otherSize = (await products.addSize(plain, t.storeId, { name: 'Único' })).id;
    await expect(products.registerProduction(cookie, t.storeId, { quantity: 1, product_size_id: otherSize })).rejects.toThrow('Product size not found');
  });

  it('a sale in a size keeps cost × factor and does not touch the supplies', async () => {
    const before = [await stock(flour), await stock(egg)];
    const sale = await sales.createSale(t.storeId, undefined, {
      items: [{ product_id: cookie, product_size_id: sizeG, quantity: 2 }, { product_id: cookie, quantity: 1 }],
    });
    expect(sale.items!.map((i) => i.unit_cost).sort()).toEqual([1.5, 2.25]);
    expect([await stock(flour), await stock(egg)]).toEqual(before);
  });

  it('fixed costs belong to one store; the profit subtracts the active ones prorated by day', async () => {
    const gas = await fixed.create(t.storeId, { name: 'Gás fictício', monthly_amount: 310 });
    await fixed.create(t.storeId, { name: 'Aluguel fictício', monthly_amount: 3100 });
    await fixed.create(t.storeId, { name: 'Desativado', monthly_amount: 999, active: false });
    expect(gas).toMatchObject({ name: 'Gás fictício', monthly_amount: 310, active: true });

    await expect(fixed.update(gas.id, otherStoreId, { monthly_amount: 1 })).rejects.toThrow('Fixed cost not found');
    await expect(fixed.remove(gas.id, otherStoreId)).rejects.toThrow('Fixed cost not found');
    expect((await fixed.list(otherStoreId, {})).summary.monthly_total).toBe(0);
    expect((await fixed.list(t.storeId, {})).summary.monthly_total).toBe(3410);

    // 10 of the 31 days of December 2026
    const r = await new ReportService().profit(t.storeId, { from: '2026-12-01', to: '2026-12-10' });
    expect(r.summary).toMatchObject({ fixed_costs_monthly: 3410, fixed_costs: 1100, profit_after_fixed: Math.round((r.summary.profit - 1100) * 100) / 100 });
    expect(r.by_month.at(-1)).toMatchObject({ month: '2026-12', fixed_costs: 1100 });
    expect(r.by_month[0]).toMatchObject({ month: '2026-07', fixed_costs: 3410, profit_after_fixed: -3410 });

    await fixed.remove(gas.id, t.storeId);
    expect((await fixed.list(t.storeId, {})).data.map((f) => f.name)).toEqual(['Aluguel fictício', 'Desativado']);
  });
});

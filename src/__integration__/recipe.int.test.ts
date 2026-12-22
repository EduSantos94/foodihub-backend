import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { RUN, createTestStore, TestStore } from './helpers.js';
import { ProductService } from '../services/ProductService.js';
import { SaleService } from '../services/SaleService.js';
import { SupplyService } from '../services/SupplyService.js';

describe.skipIf(!RUN)('product recipe ("ficha técnica"): cost, markup and the cost snapshot on sales (real database)', () => {
  let t: TestStore;
  let otherStoreId: string;
  let supplierId: string;
  let flour: string;
  let butter: string;
  let box: string;
  let cookie: string;
  const products = new ProductService();
  const sales = new SaleService();
  const supplies = new SupplyService();

  const addSupply = async (storeId: string, name: string, unit: string) =>
    (await t.ds.query('INSERT INTO supplies(store_id, name, unit_measure) VALUES ($1,$2,$3) RETURNING id', [storeId, name, unit]))[0].id;
  const buy = async (supplyId: string, unitPrice: number, date: string) => {
    const [p] = await t.ds.query('INSERT INTO purchases(store_id, supplier_id, purchase_date, total_amount) VALUES ($1,$2,$3,$4) RETURNING id', [t.storeId, supplierId, date, unitPrice]);
    await t.ds.query('INSERT INTO purchase_items(purchase_id, supply_id, quantity, unit_price, total_price) VALUES ($1,$2,1,$3,$3)', [p.id, supplyId, unitPrice]);
  };

  beforeAll(async () => {
    t = await createTestStore('recipe');
    otherStoreId = (await t.ds.query("INSERT INTO stores(name, email, document) VALUES ('outra', $1, $2) RETURNING id", [`rc-other-${Date.now()}@int-test.local`, String(Date.now()).slice(-14)]))[0].id;
    supplierId = (await t.ds.query("INSERT INTO suppliers(store_id, name) VALUES ($1, 'Atacado Teste') RETURNING id", [t.storeId]))[0].id;
    flour = await addSupply(t.storeId, 'Farinha', 'kg');
    butter = await addSupply(t.storeId, 'Manteiga', 'kg');
    box = await addSupply(t.storeId, 'Embalagem', 'un');
    cookie = (await t.ds.query("INSERT INTO products(store_id, name, price, amount) VALUES ($1, 'Cookie teste', 10, 100) RETURNING id", [t.storeId]))[0].id;
    await buy(flour, 10, '2026-01-05');
    await buy(flour, 12, '2026-02-05'); // the last purchase sets the cost
    await buy(butter, 40, '2026-01-05');
  });
  afterAll(async () => {
    // purchase items and recipes hold their supplies, so they go before the store cascade
    await t?.ds.query('DELETE FROM purchases WHERE store_id = $1', [t.storeId]);
    await t?.ds.query('DELETE FROM product_supplies WHERE store_id = $1', [t.storeId]);
    await t?.ds.query('DELETE FROM stores WHERE id = $1', [otherStoreId]);
    await t?.cleanup();
  });

  it('costs a product by the last purchase price of each supply, and keeps the markup', async () => {
    const recipe = await products.setRecipe(cookie, t.storeId, {
      items: [{ supply_id: flour, quantity: 0.08 }, { supply_id: butter, quantity: 0.03 }],
      markup_percent: 100,
    });
    expect(recipe.items.map((i) => [i.supply_name, i.unit_cost, i.total_cost])).toEqual([['Farinha', 12, 0.96], ['Manteiga', 40, 1.2]]);
    expect(recipe.cost).toBe(2.16);
    expect(recipe.markup_percent).toBe(100);

    const product = await products.getProduct(cookie, t.storeId);
    expect(product).toMatchObject({ has_recipe: true, cost: 2.16, markup_percent: 100 });
    expect((await supplies.getSupply(flour, t.storeId)).last_cost).toBe(12);
  });

  it('has no cost while a supply of the recipe was never purchased', async () => {
    const recipe = await products.setRecipe(cookie, t.storeId, {
      items: [{ supply_id: flour, quantity: 0.08 }, { supply_id: butter, quantity: 0.03 }, { supply_id: box, quantity: 1 }],
      markup_percent: 100,
    });
    expect(recipe.items.find((i) => i.supply_id === box)).toMatchObject({ unit_cost: null, total_cost: null });
    expect(recipe.cost).toBeNull();
    const listed = (await products.listProducts(t.storeId, { search: 'cookie teste' })).data[0];
    expect(listed).toMatchObject({ has_recipe: true, cost: null });
  });

  it('rejects a repeated supply, a quantity of 0 and supplies or products of another store', async () => {
    await expect(products.setRecipe(cookie, t.storeId, { items: [{ supply_id: flour, quantity: 1 }, { supply_id: flour, quantity: 2 }] })).rejects.toThrow('twice');
    await expect(products.setRecipe(cookie, t.storeId, { items: [{ supply_id: flour, quantity: 0 }] })).rejects.toThrow('greater than 0');
    const foreign = await addSupply(otherStoreId, 'Farinha de outra loja', 'kg');
    await expect(products.setRecipe(cookie, t.storeId, { items: [{ supply_id: foreign, quantity: 1 }] })).rejects.toThrow('Supply not found');
    await expect(products.getRecipe(cookie, otherStoreId)).rejects.toThrow('Product not found');
  });

  it('snapshots the cost on each sale item: a later purchase does not change old sales', async () => {
    await products.setRecipe(cookie, t.storeId, { items: [{ supply_id: flour, quantity: 0.08 }, { supply_id: butter, quantity: 0.03 }], markup_percent: 100 });
    const first = await sales.createSale(t.storeId, undefined, { items: [{ product_id: cookie, quantity: 2 }] });
    expect(first.items![0].unit_cost).toBe(2.16);

    await buy(flour, 20, '2026-03-05');
    expect((await products.getProduct(cookie, t.storeId)).cost).toBe(2.8);
    const second = await sales.createSale(t.storeId, undefined, { items: [{ product_id: cookie, quantity: 1 }] });
    expect(second.items![0].unit_cost).toBe(2.8);
    expect((await sales.getSale(first.id, t.storeId)).items![0].unit_cost).toBe(2.16);
  });

  it('blocks deleting a supply used in a recipe, and an empty list removes the recipe', async () => {
    // the box was never purchased: only the recipe holds it
    await products.setRecipe(cookie, t.storeId, { items: [{ supply_id: box, quantity: 1 }] });
    await expect(supplies.deleteSupply(box, t.storeId)).rejects.toThrow('deactivate it instead');
    const empty = await products.setRecipe(cookie, t.storeId, { items: [], markup_percent: null });
    expect(empty).toEqual({ items: [], cost: null, markup_percent: null, size_costs: [] });
    expect(await products.getProduct(cookie, t.storeId)).toMatchObject({ has_recipe: false, cost: null });
  });
});

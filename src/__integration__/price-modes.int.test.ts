import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { RUN, createTestStore, TestStore } from './helpers.js';
import { ProductService } from '../services/ProductService.js';
import { SaleService } from '../services/SaleService.js';

describe.skipIf(!RUN)('product price modes: combined price and wholesale tiers (real database)', () => {
  let t: TestStore;
  let otherStoreId: string;
  const products = new ProductService();
  const sales = new SaleService();

  beforeAll(async () => {
    t = await createTestStore('price-modes');
    otherStoreId = (await t.ds.query("INSERT INTO stores(name, email, document) VALUES ('outra', $1, $2) RETURNING id", [`pm-other-${Date.now()}@int-test.local`, String(Date.now()).slice(-14)]))[0].id;
  });
  afterAll(async () => {
    await t?.ds.query('DELETE FROM stores WHERE id = $1', [otherStoreId]);
    await t?.cleanup();
  });

  it('tiered: 6 + 4 of the same product, in two sizes, reach the "from 10" tier on both lines', async () => {
    const cookie = await products.createProduct(t.storeId, { name: 'Cookie atacado', price: 10, amount: 50, price_mode: 'tiered' });
    const choc = await products.addSize(cookie.id, t.storeId, { name: 'Chocolate' });
    const vanilla = await products.addSize(cookie.id, t.storeId, { name: 'Baunilha' });
    expect(await products.setPriceTiers(cookie.id, t.storeId, { tiers: [{ min_quantity: 20, unit_price: 8.5 }, { min_quantity: 10, unit_price: 9 }] }))
      .toEqual([{ min_quantity: 10, unit_price: 9 }, { min_quantity: 20, unit_price: 8.5 }]);

    const fetched = await products.getProduct(cookie.id, t.storeId);
    expect(fetched).toMatchObject({ price_mode: 'tiered', price_tiers: [{ min_quantity: 10, unit_price: 9 }, { min_quantity: 20, unit_price: 8.5 }] });
    const listed = (await products.listProducts(t.storeId, { search: 'cookie atacado' })).data[0];
    expect(listed.price_tiers).toEqual(fetched.price_tiers);

    const sale = await sales.createSale(t.storeId, undefined, {
      items: [
        { product_id: cookie.id, product_size_id: choc.id, quantity: 6, unit_price: 1 }, // a sent price is ignored
        { product_id: cookie.id, product_size_id: vanilla.id, quantity: 4 },
      ],
    });
    expect(sale.items!.map((i) => i.unit_price)).toEqual([9, 9]);
    expect(sale.subtotal).toBe(90);

    const few = await sales.createSale(t.storeId, undefined, { items: [{ product_id: cookie.id, quantity: 9 }] });
    expect(few.items![0].unit_price).toBe(10);

    expect(await products.setPriceTiers(cookie.id, t.storeId, { tiers: [] })).toEqual([]);
    expect(await products.getPriceTiers(cookie.id, t.storeId)).toEqual([]);
  });

  it('open: the price agreed at the sale is required and saved as sent', async () => {
    const mini = await products.createProduct(t.storeId, { name: 'Mini cookies teste', price: 0, amount: 10, price_mode: 'open' });
    await expect(sales.createSale(t.storeId, undefined, { items: [{ product_id: mini.id, quantity: 1 }] })).rejects.toThrow('Price is required for "Mini cookies teste"');
    await expect(sales.createSale(t.storeId, undefined, { items: [{ product_id: mini.id, quantity: 1, unit_price: 0 }] })).rejects.toThrow('greater than 0');

    const sale = await sales.createSale(t.storeId, undefined, { items: [{ product_id: mini.id, quantity: 2, unit_price: 7.5 }] });
    expect(sale.items![0]).toMatchObject({ unit_price: 7.5, total_price: 15 });
    const [row] = await t.ds.query('SELECT unit_price FROM sale_items WHERE sale_id = $1', [sale.id]);
    expect(row.unit_price).toBe('7.50');
  });

  it('the database rejects a bad mode and bad tiers', async () => {
    const p = await products.createProduct(t.storeId, { name: 'Bolo modo', price: 5 });
    await expect(t.ds.query("UPDATE products SET price_mode = 'free' WHERE id = $1", [p.id])).rejects.toThrow('chk_products_price_mode');
    await expect(t.ds.query('INSERT INTO product_price_tiers(product_id, min_quantity, unit_price) VALUES ($1, 1, 5)', [p.id])).rejects.toThrow('chk_product_price_tiers_min_quantity');
    await expect(products.updateProduct(p.id, t.storeId, { price_mode: 'free' as any })).rejects.toThrow('price_mode must be fixed, open or tiered');
    expect((await products.updateProduct(p.id, t.storeId, { price_mode: 'open' })).price_mode).toBe('open');
  });

  it('keeps stores apart: another store neither reads nor writes the tiers', async () => {
    const p = await products.createProduct(t.storeId, { name: 'Brownie atacado', price: 6, amount: 5, price_mode: 'tiered' });
    await products.setPriceTiers(p.id, t.storeId, { tiers: [{ min_quantity: 5, unit_price: 5 }] });

    await expect(products.getPriceTiers(p.id, otherStoreId)).rejects.toThrow('Product not found');
    await expect(products.setPriceTiers(p.id, otherStoreId, { tiers: [] })).rejects.toThrow('Product not found');
    await expect(sales.createSale(otherStoreId, undefined, { items: [{ product_id: p.id, quantity: 5 }] })).rejects.toThrow('Product not found');
    expect(await products.getPriceTiers(p.id, t.storeId)).toEqual([{ min_quantity: 5, unit_price: 5 }]);
  });
});

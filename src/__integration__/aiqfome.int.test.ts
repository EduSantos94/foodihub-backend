import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { RUN, createTestStore, TestStore } from './helpers.js';
import { SaleService } from '../services/SaleService.js';
import { IntegrationService } from '../services/IntegrationService.js';
import { AiqfomeOrderRow } from '../services/aiqfomeOrderImport.js';

const HEADER = [
  'order_number', 'date', 'city', 'store_label', 'customer', 'channel', 'service_type', 'platform_origin', 'online_payment',
  'payment_method', 'status', 'status_updated_at', 'out_for_delivery_at', 'delivered_at', 'member', 'coupon_code', 'subtotal',
  'delivery_fee', 'service_fee', 'platform_discount', 'customer_paid', 'fee_base', 'platform_fee_rate', 'platform_fee', 'net_amount',
] as const;
const row = (values: string[]): AiqfomeOrderRow => Object.fromEntries(HEADER.map((k, i) => [k, values[i]])) as AiqfomeOrderRow;

const A = row(['910000001', '02/12/2026 13:25', 'Cidade', 'Loja Teste', 'Cliente Um', 'aiqfome', 'delivery', 'Android', 'Sim', 'Pix', 'lido', '02/12/2026 13:25', '02/12/2026 14:01', '', 'Não', '', '21,00', '6,00', '1,00', '0,00', '28,00', '27,00', '14,99', '4,05', '22,95']);
const B = row(['910000002', '27/11/2026 19:41', 'Cidade', 'Loja Teste', 'Cliente Dois', 'aiqfome', 'balcony', 'iOS', 'Sim', 'Pagamento Online', 'lido', '27/11/2026 19:41', '27/11/2026 20:16', '', 'Sim', 'DESCONTOD+', '30,00', '0,00', '1,00', '10,00', '21,00', '30,00', '14,99', '4,50', '25,50']);
const C = row(['910000003', '15/11/2026 14:32', 'Cidade', 'Loja Teste', 'José ', 'aiqfome', 'delivery', 'Android', 'Sim', 'Pix', 'cancelado', '15/11/2026 14:45', '', '', 'Não', '', '0,00', '0,00', '0,00', '0,00', '0,00', '0,00', '14,99', '5,53', '-5,53']);

describe.skipIf(!RUN)('aiqfome orders import (real database)', () => {
  let t: TestStore;
  let integrationId: string;
  let productId: string;
  let otherStoreId: string;
  let otherIntegrationId: string;
  const sales = new SaleService();

  const salesOf = (storeId: string) =>
    t.ds.query(
      `SELECT s.sale_number, s.status, s.payment_status, s.payment_method, s.delivery_type, s.subtotal, s.delivery_fee, s.total_amount,
              to_char(s.sale_date, 'YYYY-MM-DD HH24:MI:SS') AS at, to_char(s.created_at, 'YYYY-MM-DD HH24:MI:SS') AS created,
              s.import_batch_id, si.external_id, si.origin, si.customer_paid, si.service_fee, si.platform_discount, si.platform_fee_rate,
              si.platform_fee, si.net_amount, si.paid_online, si.sync_status, si.origin_data
         FROM sales s JOIN sale_integrations si ON si.sale_id = s.id
        WHERE s.store_id = $1 ORDER BY s.sale_number`,
      [storeId]
    );

  beforeAll(async () => {
    t = await createTestStore('aiqfome');
    otherStoreId = (await t.ds.query("INSERT INTO stores(name, email, document) VALUES ('outra', $1, $2) RETURNING id", [`aiq-other-${Date.now()}@int-test.local`, String(Date.now()).slice(-14)]))[0].id;
  });

  beforeEach(async () => {
    for (const id of [t.storeId, otherStoreId]) {
      await t.ds.query('DELETE FROM sales WHERE store_id = $1', [id]);
      await t.ds.query('DELETE FROM integrations WHERE store_id = $1', [id]);
      await t.ds.query('DELETE FROM products WHERE store_id = $1', [id]);
    }
    integrationId = (await t.ds.query("INSERT INTO integrations(store_id, name, type) VALUES ($1, 'aiqfome', 'aiqfome') RETURNING id", [t.storeId]))[0].id;
    otherIntegrationId = (await t.ds.query("INSERT INTO integrations(store_id, name, type) VALUES ($1, 'aiqfome', 'aiqfome') RETURNING id", [otherStoreId]))[0].id;
    productId = (await t.ds.query("INSERT INTO products(store_id, name, price, amount) VALUES ($1, 'Bolo', 10, 5) RETURNING id", [t.storeId]))[0].id;
  });

  afterAll(async () => {
    await t?.ds.query('DELETE FROM sales WHERE store_id = $1', [otherStoreId]);
    await t?.ds.query('DELETE FROM stores WHERE id = $1', [otherStoreId]);
    await t?.cleanup();
  });

  it('needs an active aiqfome integration', async () => {
    await t.ds.query('UPDATE integrations SET active = false WHERE id = $1', [integrationId]);
    await expect(sales.importAiqfomeOrders(t.storeId, [A])).rejects.toThrow('Active aiqfome integration not found');
    await t.ds.query('DELETE FROM integrations WHERE id = $1', [integrationId]);
    await expect(sales.importAiqfomeOrders(t.storeId, [A])).rejects.toThrow('not found');
  });

  it('a dry run reports but writes nothing', async () => {
    const r = await sales.importAiqfomeOrders(t.storeId, [A, B, C], { dry_run: true });
    expect(r).toMatchObject({ dry_run: true, total: 3, created: 3, updated: 0, unchanged: 0, errors: 0 });
    expect(r.batch_id).toBeUndefined();
    expect(await salesOf(t.storeId)).toEqual([]);
  });

  it('creates the orders with the marketplace money, no items, no stock change and no webhooks', async () => {
    const webhooksBefore = (await t.ds.query('SELECT COUNT(*)::int AS n FROM webhook_events'))[0].n;
    const r = await sales.importAiqfomeOrders(t.storeId, [A, B, C]);
    expect(r).toMatchObject({ dry_run: false, total: 3, created: 3, updated: 0, unchanged: 0, duplicates: 0, errors: 0, records: 3 });
    expect(r.batch_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(r.summary).toMatchObject({ orders: 3, cancelled: 1, gross: 57, platform_fee: 14.08, net: 42.92 });

    const rows = await salesOf(t.storeId);
    expect(rows).toHaveLength(3);
    const [a, b, c] = rows;
    expect(a).toMatchObject({
      sale_number: '910000001', status: 'delivered', payment_status: 'paid', payment_method: 'pix', delivery_type: 'delivery',
      at: '2026-12-02 16:25:00', created: '2026-12-02 16:25:00', import_batch_id: r.batch_id,
      external_id: '910000001', origin: 'aiqfome', paid_online: true, sync_status: 'synced',
    });
    expect([a.subtotal, a.delivery_fee, a.total_amount, a.customer_paid, a.service_fee, a.platform_fee_rate, a.platform_fee, a.net_amount].map(Number))
      .toEqual([21, 6, 27, 28, 1, 14.99, 4.05, 22.95]);
    expect(a.origin_data).toMatchObject({ source: 'aiqfome_csv', customer_name: 'Cliente Um', payment_label: 'Pix', status_raw: 'lido' });
    expect(b).toMatchObject({ delivery_type: 'takeout', payment_method: 'other' });
    expect(Number(b.platform_discount)).toBe(10);
    expect(c).toMatchObject({ status: 'cancelled', payment_status: 'cancelled', sync_status: 'cancelled' });
    expect([c.total_amount, c.platform_fee, c.net_amount].map(Number)).toEqual([0, 5.53, -5.53]);

    expect((await t.ds.query('SELECT COUNT(*)::int AS n FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE s.store_id = $1', [t.storeId]))[0].n).toBe(0);
    expect((await t.ds.query('SELECT amount FROM products WHERE id = $1', [productId]))[0].amount).toBe(5);
    expect((await t.ds.query('SELECT COUNT(*)::int AS n FROM webhook_events'))[0].n).toBe(webhooksBefore);
  });

  it('re-importing the same file changes nothing', async () => {
    await sales.importAiqfomeOrders(t.storeId, [A, B, C]);
    const r = await sales.importAiqfomeOrders(t.storeId, [A, B, C]);
    expect(r).toMatchObject({ created: 0, updated: 0, unchanged: 3, duplicates: 3, errors: 0 });
    expect(r.batch_id).toBeUndefined();
    expect(r.problems.map((p) => p.reason)).toEqual(['unchanged', 'unchanged', 'unchanged']);
    expect(await salesOf(t.storeId)).toHaveLength(3);
  });

  it('an order cancelled later is updated (status and money), keeping its date and batch', async () => {
    const first = await sales.importAiqfomeOrders(t.storeId, [A, B]);
    const cancelledA = { ...A, status: 'cancelado', subtotal: '0,00', delivery_fee: '0,00', service_fee: '0,00', customer_paid: '0,00', fee_base: '0,00', net_amount: '-4,05' };
    const r = await sales.importAiqfomeOrders(t.storeId, [cancelledA, B, C]);
    expect(r).toMatchObject({ created: 1, updated: 1, unchanged: 1 });
    expect(r.problems.find((p) => p.row === 1)?.warnings).toContain('status_changed:lido->cancelado');

    const a = (await salesOf(t.storeId)).find((s: any) => s.sale_number === '910000001');
    expect(a).toMatchObject({ status: 'cancelled', payment_status: 'cancelled', sync_status: 'cancelled', created: '2026-12-02 16:25:00', import_batch_id: first.batch_id });
    expect([a.total_amount, a.net_amount].map(Number)).toEqual([0, -4.05]);
    expect(a.origin_data.status_raw).toBe('cancelado');
  });

  it('reports bad rows and orders repeated in the same file', async () => {
    const r = await sales.importAiqfomeOrders(t.storeId, [A, { ...A }, { ...B, date: 'ontem' }]);
    expect(r).toMatchObject({ created: 1, duplicates: 1, errors: 1 });
    expect(r.problems.map((p) => [p.row, p.status, p.reason ?? p.error])).toEqual([
      [2, 'duplicate', 'repeated_in_file'],
      [3, 'error', 'date_invalid'],
    ]);
  });

  it('two imports at the same time do not duplicate an order', async () => {
    const [r1, r2] = await Promise.all([sales.importAiqfomeOrders(t.storeId, [A]), sales.importAiqfomeOrders(t.storeId, [A])]);
    expect(r1.created + r2.created).toBe(1);
    expect(r1.unchanged! + r2.unchanged!).toBe(1);
    expect(await salesOf(t.storeId)).toHaveLength(1);
  });

  it('undo removes the orders the batch created, with their marketplace rows', async () => {
    const r = await sales.importAiqfomeOrders(t.storeId, [A, B]);
    await sales.undoSaleHistory(t.storeId, r.batch_id!);
    expect(await salesOf(t.storeId)).toEqual([]);
    expect((await t.ds.query('SELECT COUNT(*)::int AS n FROM sale_integrations WHERE integration_id = $1', [integrationId]))[0].n).toBe(0);
  });

  it('an integration with imported orders cannot be deleted', async () => {
    await sales.importAiqfomeOrders(t.storeId, [A]);
    await expect(new IntegrationService().deleteIntegration(integrationId, t.storeId)).rejects.toThrow('deactivate it instead');
  });

  it('never overwrites a sale typed in FoodiHub that uses the same order number (it may have taken stock)', async () => {
    const typed = await sales.createSale(t.storeId, undefined, {
      items: [{ product_id: productId, quantity: 2 }],
      integration: { integration_id: integrationId, origin: 'aiqfome', external_id: '910000001' },
    } as any);
    const r = await sales.importAiqfomeOrders(t.storeId, [{ ...A, status: 'cancelado' }]);
    expect(r).toMatchObject({ created: 0, updated: 0, duplicates: 1 });
    expect(r.problems[0].reason).toBe('exists_not_imported');
    const [row] = await t.ds.query('SELECT status, total_amount FROM sales WHERE id = $1', [typed.id]);
    expect(row.status).toBe('pending');
    expect((await t.ds.query('SELECT amount FROM products WHERE id = $1', [productId]))[0].amount).toBe(3);

    // and a second typed sale cannot reuse the number either
    await expect(
      sales.createSale(t.storeId, undefined, {
        items: [{ product_id: productId, quantity: 1 }],
        integration: { integration_id: integrationId, origin: 'aiqfome', external_id: '910000001' },
      } as any)
    ).rejects.toThrow('external_id already used for this integration');
    expect((await t.ds.query('SELECT amount FROM products WHERE id = $1', [productId]))[0].amount).toBe(3);
  });

  it('an imported order cannot be changed or cancelled by hand (the next file would undo it)', async () => {
    await sales.importAiqfomeOrders(t.storeId, [{ ...A, status: 'em preparo' }]); // unknown status -> pending
    const [{ id }] = await t.ds.query("SELECT id FROM sales WHERE store_id = $1 AND sale_number = '910000001'", [t.storeId]);
    await expect(sales.updateSale(id, t.storeId, { status: 'preparing' })).rejects.toThrow('updated by importing the file');
    await expect(sales.updateSale(id, t.storeId, { payment_status: 'paid' })).rejects.toThrow('updated by importing the file');
    await expect(sales.cancelSale(id, t.storeId)).rejects.toThrow('updated by importing the file');
    expect((await t.ds.query('SELECT status FROM sales WHERE id = $1', [id]))[0].status).toBe('pending');
  });

  it('stores are isolated: the same order number in another store is another sale', async () => {
    await sales.importAiqfomeOrders(t.storeId, [A]);
    const other = await sales.importAiqfomeOrders(otherStoreId, [A]);
    expect(other).toMatchObject({ created: 1, unchanged: 0 });
    expect(await salesOf(t.storeId)).toHaveLength(1);
    expect(await salesOf(otherStoreId)).toHaveLength(1);
    // undoing the other store's batch from this store does nothing
    await expect(sales.undoSaleHistory(t.storeId, other.batch_id!)).rejects.toThrow('not found');
    expect(await salesOf(otherStoreId)).toHaveLength(1);
    expect(otherIntegrationId).toBeTruthy();
  });

  // ==================== corrections by hand ====================

  const idOf = async (storeId: string, number: string): Promise<string> =>
    (await t.ds.query('SELECT id FROM sales WHERE store_id = $1 AND sale_number = $2', [storeId, number]))[0].id;
  const stockOf = async (id: string): Promise<number> => (await t.ds.query('SELECT amount FROM products WHERE id = $1', [id]))[0].amount;

  it('a correction by hand recomputes total and net, and the next import leaves the order alone', async () => {
    await sales.importAiqfomeOrders(t.storeId, [A]);
    const id = await idOf(t.storeId, '910000001');
    const edited = await sales.editAiqfomeOrder(id, t.storeId, { subtotal: 25, platform_fee: 5, payment_method: 'credit_card', notes: ' sem açúcar ' });
    expect(edited).toMatchObject({ subtotal: 25, delivery_fee: 6, total_amount: 31, payment_method: 'credit_card', notes: 'sem açúcar' });
    expect(edited.integration).toMatchObject({ platform_fee: 5, net_amount: 26, platform_fee_rate: 16.13 });
    expect(edited.integration!.edited_at).toBeTruthy();

    const r = await sales.importAiqfomeOrders(t.storeId, [{ ...A, status: 'cancelado' }]);
    expect(r).toMatchObject({ created: 0, updated: 0, duplicates: 1 });
    expect(r.problems[0].reason).toBe('edited_manually');
    expect((await sales.getSale(id, t.storeId)).status).toBe('delivered');
  });

  it('saving the same values does not mark the order as edited', async () => {
    await sales.importAiqfomeOrders(t.storeId, [A]);
    const id = await idOf(t.storeId, '910000001');
    const same = await sales.editAiqfomeOrder(id, t.storeId, { subtotal: 21, delivery_fee: 6, platform_fee: 4.05, status: 'delivered' });
    expect(same.integration!.edited_at).toBeNull();
  });

  it('items take stock at catalog prices, replacing gives the old ones back, and the aiqfome total stays', async () => {
    await sales.importAiqfomeOrders(t.storeId, [A]);
    const id = await idOf(t.storeId, '910000001');
    const withItems = await sales.setAiqfomeItems(id, t.storeId, [{ product_id: productId, quantity: 2 }]);
    expect(withItems.items).toHaveLength(1);
    expect(withItems.items![0]).toMatchObject({ product_name: 'Bolo', quantity: 2, unit_price: 10, total_price: 20 });
    expect(withItems.total_amount).toBe(27);
    expect(withItems.integration!.edited_at).toBeNull(); // items are not something the file carries
    expect(await stockOf(productId)).toBe(3);

    await sales.setAiqfomeItems(id, t.storeId, [{ product_id: productId, quantity: 5 }]); // 3 + 2 back = 5
    expect(await stockOf(productId)).toBe(0);
    await expect(sales.setAiqfomeItems(id, t.storeId, [{ product_id: productId, quantity: 6 }])).rejects.toThrow('Insufficient stock for product "Bolo"');
    expect(await stockOf(productId)).toBe(0); // rolled back
    expect((await sales.getSale(id, t.storeId)).items![0].quantity).toBe(5);

    await sales.setAiqfomeItems(id, t.storeId, []);
    expect(await stockOf(productId)).toBe(5);
  });

  it('saving the items again keeps the price of products already in the order; only new products take the new price', async () => {
    await sales.importAiqfomeOrders(t.storeId, [A]);
    const id = await idOf(t.storeId, '910000001');
    await sales.setAiqfomeItems(id, t.storeId, [{ product_id: productId, quantity: 1 }]);
    const brigadeiro = (await t.ds.query("INSERT INTO products(store_id, name, price, amount) VALUES ($1, 'Brigadeiro', 2, 10) RETURNING id", [t.storeId]))[0].id;
    await t.ds.query("UPDATE products SET price = 15, name = 'Bolo grande', active = false WHERE id = $1", [productId]);
    await t.ds.query('UPDATE products SET price = 3 WHERE id = $1', [brigadeiro]);

    const again = await sales.setAiqfomeItems(id, t.storeId, [
      { product_id: productId, quantity: 2 },
      { product_id: brigadeiro, quantity: 1 },
    ]);
    const byProduct = new Map(again.items!.map((i) => [i.product_id, i]));
    // the snapshot (name and price of back then) stays, even with the product now inactive
    expect(byProduct.get(productId)).toMatchObject({ product_name: 'Bolo', unit_price: 10, total_price: 20 });
    expect(byProduct.get(brigadeiro)).toMatchObject({ product_name: 'Brigadeiro', unit_price: 3, total_price: 3 });

    // once removed from the order, an inactive product cannot come back
    await sales.setAiqfomeItems(id, t.storeId, [{ product_id: brigadeiro, quantity: 1 }]);
    await expect(sales.setAiqfomeItems(id, t.storeId, [{ product_id: productId, quantity: 1 }])).rejects.toThrow('is inactive');
    await sales.setAiqfomeItems(id, t.storeId, []);
  });

  it('new items follow the price mode: tiers on the order total, an open price sent or else the suggestion', async () => {
    await sales.importAiqfomeOrders(t.storeId, [A]);
    const id = await idOf(t.storeId, '910000001');
    await t.ds.query("UPDATE products SET price_mode = 'tiered', amount = 20 WHERE id = $1", [productId]);
    await t.ds.query('INSERT INTO product_price_tiers(product_id, min_quantity, unit_price) VALUES ($1, 10, 9)', [productId]);
    const outros = (await t.ds.query("INSERT INTO products(store_id, name, price, amount, price_mode) VALUES ($1, 'Outros', 4, 10, 'open') RETURNING id", [t.storeId]))[0].id;
    const sizes = await t.ds.query("INSERT INTO product_sizes(product_id, store_id, name) VALUES ($1, $2, 'P'), ($1, $2, 'G') RETURNING id", [productId, t.storeId]);

    const order = await sales.setAiqfomeItems(id, t.storeId, [
      { product_id: productId, product_size_id: sizes[0].id, quantity: 6 },
      { product_id: productId, product_size_id: sizes[1].id, quantity: 4 },
      { product_id: outros, quantity: 1 },
    ]);
    expect(order.items!.map((i) => [i.product_name, i.quantity, i.unit_price]).sort()).toEqual([['Bolo', 4, 9], ['Bolo', 6, 9], ['Outros', 1, 4]]);
    expect(order.total_amount).toBe(27); // the aiqfome total stays

    await sales.setAiqfomeItems(id, t.storeId, []);
    const typed = await sales.setAiqfomeItems(id, t.storeId, [{ product_id: outros, quantity: 1, unit_price: 6.5 }]);
    expect(typed.items![0].unit_price).toBe(6.5);
    await sales.setAiqfomeItems(id, t.storeId, []);
  });

  it('cancelling by hand gives the items stock back and reopening takes it again', async () => {
    await sales.importAiqfomeOrders(t.storeId, [A]);
    const id = await idOf(t.storeId, '910000001');
    await sales.setAiqfomeItems(id, t.storeId, [{ product_id: productId, quantity: 2 }]);
    const cancelled = await sales.editAiqfomeOrder(id, t.storeId, { status: 'cancelled' });
    expect(cancelled).toMatchObject({ status: 'cancelled', payment_status: 'cancelled' });
    expect(await stockOf(productId)).toBe(5);
    await expect(sales.setAiqfomeItems(id, t.storeId, [{ product_id: productId, quantity: 1 }])).rejects.toThrow('Cancelled sales cannot be changed');

    await t.ds.query('UPDATE products SET amount = 1 WHERE id = $1', [productId]);
    await expect(sales.editAiqfomeOrder(id, t.storeId, { status: 'delivered' })).rejects.toThrow('Insufficient stock');
    await t.ds.query('UPDATE products SET amount = 5 WHERE id = $1', [productId]);
    expect((await sales.editAiqfomeOrder(id, t.storeId, { status: 'delivered' })).payment_status).toBe('paid');
    expect(await stockOf(productId)).toBe(3);
  });

  it('an order with items that the file cancels gives the stock back; one the file reopens is left to be done by hand', async () => {
    await sales.importAiqfomeOrders(t.storeId, [A]);
    const id = await idOf(t.storeId, '910000001');
    await sales.setAiqfomeItems(id, t.storeId, [{ product_id: productId, quantity: 2 }]);

    const cancelledA = { ...A, status: 'cancelado' };
    const dry = await sales.importAiqfomeOrders(t.storeId, [cancelledA], { dry_run: true });
    expect(dry.problems[0].warnings).toContain('stock_returned');
    expect(await stockOf(productId)).toBe(3);

    const r = await sales.importAiqfomeOrders(t.storeId, [cancelledA]);
    expect(r.updated).toBe(1);
    expect(await stockOf(productId)).toBe(5);

    const reopened = await sales.importAiqfomeOrders(t.storeId, [A]);
    expect(reopened).toMatchObject({ updated: 0, duplicates: 1 });
    expect(reopened.problems[0].reason).toBe('reopened_with_items');
    expect((await sales.getSale(id, t.storeId)).status).toBe('cancelled');
    expect(await stockOf(productId)).toBe(5);
  });

  it('undoing the import gives back the stock of items added by hand', async () => {
    const r = await sales.importAiqfomeOrders(t.storeId, [A, C]);
    await sales.setAiqfomeItems(await idOf(t.storeId, '910000001'), t.storeId, [{ product_id: productId, quantity: 2 }]);
    expect(await stockOf(productId)).toBe(3);
    await sales.undoSaleHistory(t.storeId, r.batch_id!);
    expect(await stockOf(productId)).toBe(5);
    expect(await salesOf(t.storeId)).toEqual([]);
  });

  it('links a customer of the store, and only to orders of the aiqfome file', async () => {
    await sales.importAiqfomeOrders(t.storeId, [A]);
    await sales.importAiqfomeOrders(otherStoreId, [A]);
    const id = await idOf(t.storeId, '910000001');
    const otherId = await idOf(otherStoreId, '910000001');
    const [{ id: customerId }] = await t.ds.query("INSERT INTO customers(store_id, first_name) VALUES ($1, 'Fulano') RETURNING id", [t.storeId]);
    const [{ id: foreignCustomer }] = await t.ds.query("INSERT INTO customers(store_id, first_name) VALUES ($1, 'Outro') RETURNING id", [otherStoreId]);

    expect((await sales.setAiqfomeCustomer(id, t.storeId, customerId)).customer_id).toBe(customerId);
    await expect(sales.setAiqfomeCustomer(id, t.storeId, foreignCustomer)).rejects.toThrow('Customer not found');
    await expect(sales.setAiqfomeCustomer(otherId, t.storeId, customerId)).rejects.toThrow('Sale not found');
    expect((await sales.setAiqfomeCustomer(id, t.storeId, null)).customer_id).toBeNull();

    const typed = await sales.createSale(t.storeId, undefined, { items: [{ product_id: productId, quantity: 1 }] } as any);
    await expect(sales.setAiqfomeCustomer(typed.id, t.storeId, customerId)).rejects.toThrow('Only orders imported from the aiqfome file');
    await expect(sales.editAiqfomeOrder(typed.id, t.storeId, { status: 'delivered' })).rejects.toThrow('Only orders imported from the aiqfome file');
    await expect(sales.setAiqfomeItems(otherId, t.storeId, [])).rejects.toThrow('Sale not found');
    await t.ds.query('DELETE FROM customers WHERE store_id IN ($1, $2)', [t.storeId, otherStoreId]);
  });

  it('refuses bad corrections', async () => {
    await sales.importAiqfomeOrders(t.storeId, [A]);
    const id = await idOf(t.storeId, '910000001');
    await expect(sales.editAiqfomeOrder(id, t.storeId, { status: 'preparing' as any })).rejects.toThrow('status must be one of');
    await expect(sales.editAiqfomeOrder(id, t.storeId, { subtotal: -1 })).rejects.toThrow('subtotal must be a number');
    await expect(sales.editAiqfomeOrder(id, t.storeId, { payment_method: 'cheque' as any })).rejects.toThrow('payment_method must be one of');
    await expect(sales.setAiqfomeItems(id, t.storeId, [{ product_id: productId, quantity: 0 }])).rejects.toThrow('positive integer');
    await expect(sales.editAiqfomeOrder('nao-e-uuid', t.storeId, {})).rejects.toThrow('Sale not found');
  });

  it('an item discount (aiqfome promotion) lowers the item total but keeps the catalog price and the stock', async () => {
    await sales.importAiqfomeOrders(t.storeId, [A]);
    const id = await idOf(t.storeId, '910000001');
    const saved = await sales.setAiqfomeItems(id, t.storeId, [{ product_id: productId, quantity: 3, discount_percent: 30 }]);
    expect(saved.items![0]).toMatchObject({ unit_price: 10, discount_percent: 30, total_price: 21, quantity: 3 });
    expect(await stockOf(productId)).toBe(2);
    await expect(sales.setAiqfomeItems(id, t.storeId, [{ product_id: productId, quantity: 1, discount_percent: 101 }])).rejects.toThrow('discount_percent must be');
    await expect(sales.setAiqfomeItems(id, t.storeId, [{ product_id: productId, quantity: 1, discount_percent: -5 }])).rejects.toThrow('discount_percent must be');
    expect((await sales.getSale(id, t.storeId)).items![0].discount_percent).toBe(30);
  });
});

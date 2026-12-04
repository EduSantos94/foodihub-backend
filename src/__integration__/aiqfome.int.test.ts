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
});

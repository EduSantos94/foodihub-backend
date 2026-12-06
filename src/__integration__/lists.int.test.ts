import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { RUN, createTestStore, TestStore } from './helpers.js';
import { SaleService } from '../services/SaleService.js';
import { CustomerService } from '../services/CustomerService.js';

describe.skipIf(!RUN)('sale and customer lists: search, customer filter and summary (real database)', () => {
  let t: TestStore;
  let otherStoreId: string;
  let joseId: string;
  let mariaId: string;
  const sales = new SaleService();
  const customers = new CustomerService();

  const addCustomer = async (storeId: string, first: string, last: string | null, phone: string | null) =>
    (await t.ds.query('INSERT INTO customers(store_id, first_name, last_name, phone) VALUES ($1,$2,$3,$4) RETURNING id', [storeId, first, last, phone]))[0].id;
  const addSale = async (storeId: string, opts: { number: string; customer?: string; status?: string; total: number; paid?: boolean; date: string }) =>
    (await t.ds.query(
      `INSERT INTO sales(store_id, customer_id, sale_number, sale_date, subtotal, total_amount, status, payment_status)
       VALUES ($1,$2,$3,$4,$5,$5,$6,$7) RETURNING id`,
      [storeId, opts.customer ?? null, opts.number, opts.date, opts.total, opts.status ?? 'delivered', opts.paid === false ? 'pending' : opts.status === 'cancelled' ? 'cancelled' : 'paid']
    ))[0].id;

  beforeAll(async () => {
    t = await createTestStore('lists');
    otherStoreId = (await t.ds.query("INSERT INTO stores(name, email, document) VALUES ('outra', $1, $2) RETURNING id", [`ls-other-${Date.now()}@int-test.local`, String(Date.now()).slice(-14)]))[0].id;
    joseId = await addCustomer(t.storeId, 'José', 'da Conceição', '45999120000');
    mariaId = await addCustomer(t.storeId, 'Maria', null, null);
    await addCustomer(otherStoreId, 'José', 'Outro', '45999120000');
    await addSale(t.storeId, { number: 'V-1', customer: joseId, total: 30, date: '2026-01-10 12:00' });
    await addSale(t.storeId, { number: 'V-2', customer: joseId, total: 50, paid: false, date: '2026-02-10 12:00' });
    await addSale(t.storeId, { number: 'V-3', customer: joseId, status: 'cancelled', total: 99, date: '2026-03-10 12:00' });
    await addSale(t.storeId, { number: 'V-4', customer: mariaId, total: 10, date: '2026-03-11 12:00' });
    const aiq = await addSale(t.storeId, { number: '777123', total: 40, date: '2026-03-12 12:00' });
    const integrationId = (await t.ds.query("INSERT INTO integrations(store_id, name, type) VALUES ($1, 'aiqfome', 'aiqfome') RETURNING id", [t.storeId]))[0].id;
    await t.ds.query(
      `INSERT INTO sale_integrations(sale_id, integration_id, origin, external_id, origin_data) VALUES ($1, $2, 'aiqfome', '777123', '{"customer_name":"Zélia"}')`,
      [aiq, integrationId]
    );
  });
  afterAll(async () => {
    await t?.ds.query('DELETE FROM stores WHERE id = $1', [otherStoreId]);
    await t?.cleanup();
  });

  it('searches customers by name without accents, by phone digits, only in the store', async () => {
    const byName = await customers.listCustomers(t.storeId, { search: 'jose conceicao' });
    expect(byName.data.map((c) => c.id)).toEqual([joseId]);
    expect((await customers.listCustomers(t.storeId, { search: '(45) 99912' })).data.map((c) => c.id)).toEqual([joseId]);
    expect((await customers.listCustomers(t.storeId, { search: '%' })).pagination.total).toBe(0);
    expect((await customers.listCustomers(t.storeId, { page: 1, limit: 1 })).pagination.total).toBe(2);
  });

  it('lists sales with the customer name and searches by customer, number and aiqfome name', async () => {
    const all = await sales.listSales(t.storeId, { page: 1, limit: 2 });
    expect(all.pagination.total).toBe(5);
    expect(all.data.map((s) => s.sale_number)).toEqual(['777123', 'V-4']);
    expect(all.data[1].customer_name).toBe('Maria');

    const page2 = await sales.listSales(t.storeId, { page: 2, limit: 2 });
    expect(page2.data.map((s) => s.sale_number)).toEqual(['V-3', 'V-2']);
    expect(page2.data[0].customer_name).toBe('José da Conceição');

    expect((await sales.listSales(t.storeId, { search: 'JOSE' })).pagination.total).toBe(3);
    expect((await sales.listSales(t.storeId, { search: 'zelia' })).data.map((s) => s.sale_number)).toEqual(['777123']);
    expect((await sales.listSales(t.storeId, { search: '7771' })).pagination.total).toBe(1);
    expect((await sales.listSales(t.storeId, { search: 'v-4' })).data[0].customer_name).toBe('Maria');
    expect((await sales.listSales(otherStoreId, { search: 'jose' })).pagination.total).toBe(0);
  });

  it("returns a customer's orders with the summary, and 404 for another store's customer", async () => {
    const r = await sales.listSales(t.storeId, { customer_id: joseId, page: 1, limit: 10 });
    expect(r.data.map((s) => s.sale_number)).toEqual(['V-3', 'V-2', 'V-1']);
    expect(r.summary).toMatchObject({ orders: 2, cancelled: 1, total_spent: 80, pending_amount: 50, average_ticket: 40 });
    expect(new Date(r.summary!.first_order_at!).getMonth()).toBe(0);
    await expect(sales.listSales(otherStoreId, { customer_id: joseId })).rejects.toThrow('Customer not found');
  });
});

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
    // habits leave the cancelled order out; V-1 gets items to rank the products
    const [v1] = await t.ds.query("SELECT id FROM sales WHERE store_id = $1 AND sale_number = 'V-1'", [t.storeId]);
    const product = async (name: string) => (await t.ds.query('INSERT INTO products(store_id, name, price) VALUES ($1, $2, 10) RETURNING id', [t.storeId, name]))[0].id;
    const [a, b] = [await product('Bolo Teste'), await product('Torta Teste')];
    await t.ds.query(
      `INSERT INTO sale_items(sale_id, product_id, product_name, quantity, unit_price, total_price) VALUES ($1, $2, 'Bolo Teste', 1, 10, 10), ($1, $3, 'Torta Teste', 2, 10, 20)`,
      [v1.id, a, b]
    );
    const h = (await sales.listSales(t.storeId, { customer_id: joseId })).summary!;
    expect(h.channels).toEqual([{ channel: 'store', orders: 2, total: 80 }]);
    expect(h.payment_methods.reduce((n, p) => n + p.orders, 0)).toBe(2);
    expect(h.top_products.map((p) => [p.name, p.quantity])).toEqual([['Torta Teste', 2], ['Bolo Teste', 1]]);
    await expect(sales.listSales(otherStoreId, { customer_id: joseId })).rejects.toThrow('Customer not found');
  });
});

describe.skipIf(!RUN)('the standard list search on every resource (real database)', () => {
  let t: TestStore;
  const tag = `zq${Date.now().toString(36)}`; // unique word, so global lists (categories, stores) only match our rows
  const q = (sql: string, params: unknown[] = []) => t.ds.query(sql, params);
  const one = async (sql: string, params: unknown[]) => (await q(sql, params))[0].id as string;

  beforeAll(async () => {
    t = await createTestStore('search');
    await q("INSERT INTO products(store_id, name, description, price, amount) VALUES ($1, 'Pão de Mel', 'cobertura de chocolate', 5, 1), ($1, 'Bolo', NULL, 9, 1)", [t.storeId]);
    const sup = await one("INSERT INTO suppliers(store_id, name, phone, cnpj) VALUES ($1, 'Atacadão Açúcar', '44999887766', '12345678000199') RETURNING id", [t.storeId]);
    await q("INSERT INTO suppliers(store_id, name) VALUES ($1, 'Mercado Central')", [t.storeId]);
    const leite = await one("INSERT INTO supplies(store_id, name, unit_measure) VALUES ($1, 'Leite Condensado', 'un') RETURNING id", [t.storeId]);
    await q("INSERT INTO supplies(store_id, name, unit_measure) VALUES ($1, 'Farinha', 'kg')", [t.storeId]);
    const p1 = await one("INSERT INTO purchases(store_id, supplier_id, purchase_date, purchase_number) VALUES ($1, $2, '2026-01-05', 'C-1') RETURNING id", [t.storeId, sup]);
    await q('INSERT INTO purchase_items(purchase_id, supply_id, quantity, unit_price, total_price) VALUES ($1, $2, 2, 8, 16)', [p1, leite]);
    await q("INSERT INTO purchases(store_id, supplier_id, purchase_date, purchase_number) VALUES ($1, $2, '2026-01-06', 'C-2')", [t.storeId, sup]);
    await q("INSERT INTO owner_withdrawals(store_id, withdrawn_on, description, category, amount) VALUES ($1, '2026-01-10', 'Distribuição de lucro', 'Empresa', 300), ($1, '2026-01-11', 'Remédio', 'Farmácia', 40)", [t.storeId]);
    await q("INSERT INTO integrations(store_id, name, type) VALUES ($1, 'Loja no aiqfome', 'aiqfome'), ($1, 'Site', 'custom')", [t.storeId]);
    await q("INSERT INTO fixed_costs(store_id, name, monthly_amount, active) VALUES ($1, 'Gás de cozinha', 180, true), ($1, 'Aluguel', 2000, true), ($1, 'Água antiga', 90, false)", [t.storeId]);
    await q("INSERT INTO users(store_id, email, password_hash, first_name, last_name, role) VALUES ($1, $2, 'x', 'Júlia', 'Souza', 'staff')", [t.storeId, `${tag}@int-test.local`]);
    await q('INSERT INTO categories(name, description) VALUES ($1, $2)', [`Doces ${tag}`, 'Brigadeiros e afins']);
  });
  afterAll(async () => {
    await t?.ds.query('DELETE FROM categories WHERE name = $1', [`Doces ${tag}`]);
    await t?.ds.query('DELETE FROM purchases WHERE store_id = $1', [t.storeId]);
    await t?.ds.query('DELETE FROM users WHERE store_id = $1', [t.storeId]);
    await t?.cleanup();
  });

  it('products, suppliers (also by phone/CNPJ digits), supplies and integrations', async () => {
    const { ProductService } = await import('../services/ProductService.js');
    const { SupplierService } = await import('../services/SupplierService.js');
    const { SupplyService } = await import('../services/SupplyService.js');
    const { IntegrationService } = await import('../services/IntegrationService.js');
    const names = (r: { data: { name: string }[] }) => r.data.map((x) => x.name);

    expect(names(await new ProductService().listProducts(t.storeId, { search: 'pao mel' }))).toEqual(['Pão de Mel']);
    expect(names(await new ProductService().listProducts(t.storeId, { search: 'CHOCOLATE' }))).toEqual(['Pão de Mel']);
    expect((await new ProductService().listProducts(t.storeId, {})).pagination.total).toBe(2);
    expect(names(await new SupplierService().listSuppliers(t.storeId, { search: 'acucar' }))).toEqual(['Atacadão Açúcar']);
    expect(names(await new SupplierService().listSuppliers(t.storeId, { search: '(44) 99988' }))).toEqual(['Atacadão Açúcar']);
    expect(names(await new SupplierService().listSuppliers(t.storeId, { search: '12.345.678' }))).toEqual(['Atacadão Açúcar']);
    expect(names(await new SupplyService().listSupplies(t.storeId, { search: 'leite' }))).toEqual(['Leite Condensado']);
    expect(names(await new IntegrationService().listIntegrations(t.storeId, { search: 'aiqfome' }))).toEqual(['Loja no aiqfome']);
  });

  it('purchases by number, supplier name or a bought supply', async () => {
    const { PurchaseService } = await import('../services/PurchaseService.js');
    const nums = async (search: string) => (await new PurchaseService().listPurchases(t.storeId, { search })).data.map((p) => p.purchase_number);
    expect(await nums('atacadao')).toEqual(['C-2', 'C-1']);
    expect((await new PurchaseService().listPurchases(t.storeId, { search: 'c-1' })).data[0].supplier_name).toBe('Atacadão Açúcar');
    expect(await nums('condensado')).toEqual(['C-1']);
    expect(await nums('c-2')).toEqual(['C-2']);
    expect(await nums('nada disso')).toEqual([]);
  });

  it('withdrawals: the total follows the search', async () => {
    const { WithdrawalService } = await import('../services/WithdrawalService.js');
    const r = await new WithdrawalService().list(t.storeId, { search: 'farmacia' });
    expect(r.data.map((w) => w.description)).toEqual(['Remédio']);
    expect(r.total_amount).toBe(40);
    expect((await new WithdrawalService().list(t.storeId, {})).total_amount).toBe(340);
  });

  it('fixed costs: active first, by name; the monthly total counts every active one', async () => {
    const { FixedCostService } = await import('../services/FixedCostService.js');
    const all = await new FixedCostService().list(t.storeId, {});
    expect(all.data.map((f) => f.name)).toEqual(['Aluguel', 'Gás de cozinha', 'Água antiga']);
    expect(all.summary.monthly_total).toBe(2180);
    const r = await new FixedCostService().list(t.storeId, { search: 'GAS' });
    expect(r.data.map((f) => f.name)).toEqual(['Gás de cozinha']);
    expect(r.summary.monthly_total).toBe(2180);
  });

  it('users of the store, categories and stores', async () => {
    const { UserService } = await import('../services/UserService.js');
    const { CategoryService } = await import('../services/CategoryService.js');
    const { StoreService } = await import('../services/StoreService.js');
    expect((await new UserService().getUsersByStore(t.storeId, { search: 'julia' })).data.map((u) => u.email)).toEqual([`${tag}@int-test.local`]);
    expect((await new CategoryService().listCategories({ search: `${tag} doces` })).data.map((c) => c.name)).toEqual([`Doces ${tag}`]);
    expect((await new CategoryService().listCategories({ search: 'brigadeiros ' + tag })).pagination.total).toBe(1);
    const stores = await new StoreService().listStores({ search: 'search', limit: 100 });
    expect(stores.data.some((s) => s.id === t.storeId)).toBe(true);
  });
});

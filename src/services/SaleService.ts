import { installmentCount } from './installments.js';
import { randomUUID } from 'crypto';
import { EntityManager, Repository } from 'typeorm';
import { createDataSource } from '../database/connection.js';
import { SaleModel } from '../database/models/SaleModel.js';
import { SaleItemModel } from '../database/models/SaleItemModel.js';
import { SaleIntegrationModel } from '../database/models/SaleIntegrationModel.js';
import { SaleQueries } from '../database/queries/SaleQueries.js';
import { CustomerModel } from '../database/models/CustomerModel.js';
import { ProductModel } from '../database/models/ProductModel.js';
import { insertChunks } from '../database/queries/bulkInsert.js';
import { findProductCosts, sizedCost, Sql } from '../database/queries/recipeQueries.js';
import { findPriceTiers } from '../database/queries/priceTierQueries.js';
import { quantityByProduct, unitPriceFor } from './pricing.js';
import { isUuid } from '../utils/uuid.js';
import { assertRows, ImportProblem, ImportResult, MAX_REPORTED_PROBLEMS, normalizeText, parseDate, runGroupedImport } from './importCommon.js';
import { AiqfomeOrder, AiqfomeOrderRow, orderFingerprint, prepareAiqfomeOrder, StoredAiqfomeOrder, storedFingerprint, summarize } from './aiqfomeOrderImport.js';
import { IntegrationModel } from '../database/models/IntegrationModel.js';
import { buildSale, CatalogProduct, prepareSaleLine, SaleHistoryRow, SaleLine, SaleRecord, saleKeys } from './saleHistoryImport.js';
import { WebhookDispatcher, WebhookEventType } from './WebhookDispatcher.js';
import {
  CreateSaleRequest,
  CreateSaleItemRequest,
  UpdateSaleRequest,
  UpdateAiqfomeOrderRequest,
  SalePaymentMethod,
  SaleResponse,
  SaleItemResponse,
  SaleIntegrationResponse,
  PaginatedResponse,
  PaginationQuery,
  SaleListQuery,
  CustomerOrderSummary,
  SaleStatus,
} from '../types/index.js';

const round2 = (n: number): number => Math.round(n * 100) / 100;
/** NUMERIC columns arrive as text; NULL stays null. */
const money = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const AIQFOME_EDIT_STATUSES = ['pending', 'delivered', 'cancelled'] as const;
const SALE_PAYMENT_METHODS: SalePaymentMethod[] = ['cash', 'credit_card', 'debit_card', 'pix', 'bank_transfer', 'other'];
const MAX_ORDER_AMOUNT = 1_000_000;
const MAX_ORDER_ITEMS = 100;

/** An aiqfome order as read (and locked) for a correction. NUMERIC columns are text. */
interface LockedAiqfomeOrder {
  status: SaleStatus;
  payment_method: SalePaymentMethod;
  delivery_type: 'delivery' | 'takeout' | 'dine_in';
  subtotal: string;
  delivery_fee: string;
  notes: string | null;
  si_id: string;
  platform_fee: string | null;
  platform_fee_rate: string | null;
  net_amount: string | null;
}

export class SaleService {
  private queries?: SaleQueries;
  private dispatcher = new WebhookDispatcher();

  private async ensureQueries(): Promise<SaleQueries> {
    if (!this.queries) {
      const ds = await createDataSource();
      const repo: Repository<SaleModel> = ds.getRepository(SaleModel);
      this.queries = new SaleQueries(repo);
    }
    return this.queries;
  }

  async createSale(storeId: string, userId: string | undefined, data: CreateSaleRequest): Promise<SaleResponse> {
    const q = await this.ensureQueries();

    if (!data.items || data.items.length === 0) {
      throw new Error('Sale must have at least one item');
    }

    const installments = installmentCount(data.installments ?? 1, 'installments');
    if (installments > 1 && data.payment_method !== 'credit_card') throw new Error('installments above 1 are only for credit card');

    const discount = data.discount ?? 0;
    const tax = data.tax ?? 0;
    if (discount < 0 || tax < 0) throw new Error('discount and tax cannot be negative');

    if (data.customer_id) {
      const customer = await q.findCustomerById(data.customer_id, storeId);
      if (!customer) throw new Error('Customer not found');
    }

    if (data.integration) {
      const integration = await q.findIntegrationById(data.integration.integration_id, storeId);
      if (!integration) throw new Error('Integration not found');
    }

    // Validate each product belongs to the store, then build items with a snapshot of name and price
    const lines: { item: CreateSaleItemRequest; product: ProductModel; factor: number }[] = [];
    for (const item of data.items) {
      if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
        throw new Error('Item quantity must be a positive integer');
      }

      const product = await q.findProductById(item.product_id, storeId);
      if (!product) throw new Error('Product not found');
      if (!product.active) throw new Error(`Product "${product.name}" is inactive`);

      let factor = 1;
      if (item.product_size_id) {
        const size = await q.findProductSize(item.product_size_id, product.id, storeId);
        if (!size) throw new Error('Product size not found');
        factor = Number(size.recipe_factor ?? 1);
      }
      lines.push({ item, product, factor });
    }

    // The price comes from the product (by its price mode); only an 'open' product takes the price sent with the item
    const priceOf = await this.pricer(await createDataSource(), storeId, lines);
    const items: Partial<SaleItemModel>[] = lines.map(({ item, product }) => {
      const unit_price = priceOf(product, item.unit_price);
      return {
        product_id: product.id,
        product_size_id: item.product_size_id,
        product_name: product.name,
        quantity: item.quantity,
        unit_price,
        total_price: round2(unit_price * item.quantity),
        notes: item.notes,
      };
    });

    // Cost snapshot (recipe × size factor): a later purchase at another price must not change the cost of this sale
    const costs = await findProductCosts(await createDataSource(), storeId, items.map((i) => i.product_id!));
    items.forEach((i, n) => (i.unit_cost = sizedCost(costs.get(i.product_id!), lines[n].factor)));

    const subtotal = round2(items.reduce((sum, i) => sum + Number(i.total_price), 0));
    const total_amount = round2(subtotal - discount + tax);
    if (total_amount < 0) throw new Error('discount cannot be greater than the sale total');

    let saleId: string;
    try {
      saleId = await q.createSaleWithItems(
      {
        store_id: storeId,
        customer_id: data.customer_id,
        sale_number: data.sale_number,
        delivery_type: data.delivery_type ?? 'takeout',
        delivery_address: data.delivery_address,
        subtotal,
        discount,
        tax,
        total_amount,
        status: 'pending',
        payment_method: data.payment_method ?? 'cash',
        payment_status: 'pending',
        installments,
        notes: data.notes,
        created_by: userId,
      },
      items,
      data.integration
        ? {
            integration_id: data.integration.integration_id,
            origin: data.integration.origin,
            external_id: data.integration.external_id,
            external_order_number: data.integration.external_order_number,
            origin_data: data.integration.origin_data,
            sync_status: 'pending',
          }
        : undefined
      );
    } catch (err) {
      const driver = (err as { driverError?: { code?: string; constraint?: string } }).driverError;
      if (driver?.code === '23505' && driver.constraint === 'uq_sale_integrations_external') {
        throw new Error('external_id already used for this integration');
      }
      throw err;
    }

    const full = await q.findSaleById(saleId, storeId);
    const response = this.mapSale(full!);
    await this.emit(storeId, 'order.created', response);
    return response;
  }

  async getSale(id: string, storeId: string): Promise<SaleResponse> {
    const q = await this.ensureQueries();
    const sale = await q.findSaleById(id, storeId);
    if (!sale) throw new Error('Sale not found');
    return this.mapSale(sale);
  }

  /**
   * Lists sales with the linked customer's name. With `customer_id`, it also returns that customer's
   * order summary (404 when the customer is not in the store).
   */
  async listSales(
    storeId: string,
    query: SaleListQuery
  ): Promise<PaginatedResponse<SaleResponse> & { summary?: CustomerOrderSummary }> {
    const q = await this.ensureQueries();
    const page = query.page || 1;
    const limit = query.limit || 10;
    const skip = (page - 1) * limit;

    let summary: CustomerOrderSummary | undefined;
    if (query.customer_id) {
      if (!(await q.findCustomerById(query.customer_id, storeId))) throw new Error('Customer not found');
      const [r, habits] = await Promise.all([q.customerSummary(storeId, query.customer_id), q.customerHabits(storeId, query.customer_id)]);
      summary = {
        orders: Number(r?.orders ?? 0),
        cancelled: Number(r?.cancelled ?? 0),
        total_spent: Number(r?.total_spent ?? 0),
        pending_amount: Number(r?.pending_amount ?? 0),
        average_ticket: Number(r?.orders) ? Math.round((Number(r.total_spent) / Number(r.orders)) * 100) / 100 : 0,
        first_order_at: r?.first_order_at ?? null,
        last_order_at: r?.last_order_at ?? null,
        channels: habits.channels.map((c: any) => ({ channel: c.channel, orders: c.orders, total: Number(c.total) })),
        payment_methods: habits.payments.map((p: any) => ({ method: p.method, orders: p.orders })),
        top_products: habits.products.map((p: any) => ({ product_id: p.product_id, name: p.name, quantity: p.quantity, orders: p.orders })),
      };
    }

    const [sales, total] = await q.findAllByStore(storeId, query.status, skip, limit, {
      customerId: query.customer_id,
      search: query.search,
    });
    const ids = [...new Set(sales.map((s) => s.customer_id).filter((id): id is string => !!id))];
    const names = await q.findCustomerNames(storeId, ids);
    return {
      data: sales.map((s) => ({
        ...this.mapSale(s),
        ...(s.customer_id ? { customer_name: names.get(s.customer_id) ?? null } : {}),
      })),
      pagination: { page, limit, total, total_pages: Math.ceil(total / limit) },
      ...(summary ? { summary } : {}),
    };
  }

  async updateSale(id: string, storeId: string, data: UpdateSaleRequest): Promise<SaleResponse> {
    const q = await this.ensureQueries();
    const existing = await q.findSaleById(id, storeId);
    if (!existing) throw new Error('Sale not found');
    if (existing.status === 'cancelled') throw new Error('Cancelled sales cannot be changed');
    this.assertNotFromAiqfomeFile(existing);

    // Cancelling gives the stock back
    if (data.status === 'cancelled') {
      return this.cancelSale(id, storeId);
    }

    // Delivered is final: going back (e.g. to pending) would open the way to a cancel that returns stock
    if (existing.status === 'delivered' && data.status !== undefined && data.status !== 'delivered') {
      throw new Error('Delivered sales cannot change status');
    }

    const updateData: Partial<SaleModel> = { updated_at: new Date() };
    if (data.status !== undefined) updateData.status = data.status;
    if (data.delivery_address !== undefined) updateData.delivery_address = data.delivery_address;
    if (data.payment_method !== undefined) updateData.payment_method = data.payment_method;
    // installments only exist on credit card
    if (data.payment_method !== undefined && data.payment_method !== 'credit_card') updateData.installments = 1;
    if (data.notes !== undefined) updateData.notes = data.notes;
    if (data.payment_status !== undefined) {
      updateData.payment_status = data.payment_status;
      if (data.payment_status === 'paid' && !existing.paid_at) updateData.paid_at = new Date();
    }

    const updated = await q.updateSale(id, storeId, updateData);
    const response = this.mapSale(updated!);
    await this.emit(storeId, 'order.updated', response);
    return response;
  }

  async cancelSale(id: string, storeId: string): Promise<SaleResponse> {
    const q = await this.ensureQueries();
    const existing = await q.findSaleById(id, storeId);
    if (!existing) throw new Error('Sale not found');
    if (existing.status === 'cancelled') throw new Error('Sale is already cancelled');
    if (existing.status === 'delivered') throw new Error('Delivered sales cannot be cancelled');
    this.assertNotFromAiqfomeFile(existing);

    // A sale imported as history never took anything from stock, so cancelling it gives nothing back
    const imported = !!(existing as SaleModel & { import_batch_id?: string }).import_batch_id;
    await q.cancelSale(
      id,
      storeId,
      imported ? [] : (existing.items ?? []).map((i: SaleItemModel) => ({ product_id: i.product_id, quantity: Number(i.quantity) }))
    );

    const updated = await q.findSaleById(id, storeId);
    const response = this.mapSale(updated!);
    await this.emit(storeId, 'order.cancelled', response);
    return response;
  }

  /**
   * Imports the sales history from a spreadsheet with one row per item sold. Rows of the same customer,
   * day, payment method and situation become one order with its items (prices as of the day). It never
   * changes product stock and never fires webhooks. Customers are matched by name; products by name, and
   * a product that is not in the catalog is created inactive (unless `create_missing_products` is false).
   * `default_date` dates the rows that have none. `dry_run` only reports. An order that already exists
   * is skipped. Returns a `batch_id` that undoSaleHistory understands.
   */
  async importSaleHistory(
    storeId: string,
    rows: SaleHistoryRow[],
    options: { dry_run?: boolean; default_date?: string; create_missing_products?: boolean; group_lines?: boolean } = {}
  ): Promise<ImportResult> {
    const defaultText = (options.default_date ?? '').trim();
    const defaultDate = defaultText ? parseDate(defaultText) : null;
    if (defaultText && !defaultDate) throw new Error('default_date is not a valid date');
    const createMissing = options.create_missing_products !== false;
    const groupLines = options.group_lines !== false;
    const dryRun = options.dry_run === true;

    const ds = await createDataSource();
    const customers = new Map<string, string>();
    for (const c of await ds.getRepository(CustomerModel).find({ where: { store_id: storeId }, select: ['id', 'first_name', 'last_name'] })) {
      const key = normalizeText(`${c.first_name} ${c.last_name ?? ''}`);
      if (!customers.has(key)) customers.set(key, c.id);
    }
    const products = new Map<string, CatalogProduct>();
    for (const p of await ds.getRepository(ProductModel).find({ where: { store_id: storeId }, select: ['id', 'name', 'price'] })) {
      const key = normalizeText(p.name);
      if (!products.has(key)) products.set(key, { id: p.id, name: p.name, price: Number(p.price) });
    }

    const known = new Set<string>();
    const stamp = (d: Date | string) => (d instanceof Date ? d.toISOString().slice(0, 19).replace('T', ' ') : String(d));
    for (const sale of await ds.getRepository(SaleModel).find({
      where: { store_id: storeId },
      select: ['sale_number', 'sale_date', 'customer_id', 'payment_method', 'payment_status', 'total_amount'],
    })) {
      for (const key of saleKeys({ at: stamp(sale.sale_date), customer: sale.customer_id ?? '', method: sale.payment_method, paymentStatus: sale.payment_status, total: Number(sale.total_amount), number: sale.sale_number })) known.add(key);
    }

    const batchId = randomUUID();
    let counter = 0;
    const result = await runGroupedImport<SaleLine, SaleRecord>(rows, dryRun, {
      prepare: (raw) => prepareSaleLine(raw, { defaultDate: defaultDate ?? undefined, customers, products, createMissingProducts: createMissing }),
      groupKey: (l) =>
        l.number
          ? `n|${normalizeText(l.number)}`
          : `${l.date.date}|${l.date.time ?? ''}|${l.customerKey}|${l.method}|${l.paymentStatus}${groupLines ? '' : `|${counter++}`}`,
      build: buildSale,
      check: (record) => {
        const keys = saleKeys({ at: record.at, customer: record.customerId ?? '', method: record.method, paymentStatus: record.paymentStatus, total: record.total, number: record.number });
        if (keys.some((k) => known.has(k))) return 'same';
        keys.forEach((k) => known.add(k));
        return undefined;
      },
      insert: (records) =>
        ds.transaction(async (manager) => {
          // products that were sold but are not in the catalog: created inactive, priced as the sale was
          const created = new Map<string, string>();
          const newProducts: Record<string, unknown>[] = [];
          for (const r of records) {
            for (const item of r.items) {
              const key = normalizeText(item.productName);
              if (item.productId || created.has(key)) continue;
              const id = randomUUID();
              created.set(key, id);
              newProducts.push({ id, store_id: storeId, name: item.productName, price: item.unitPrice, amount: 0, active: false, import_batch_id: batchId });
            }
          }
          await insertChunks(manager, ProductModel, newProducts);

          const saleRows: Record<string, unknown>[] = [];
          const itemRows: Record<string, unknown>[] = [];
          for (const r of records) {
            const id = randomUUID();
            saleRows.push({
              id,
              store_id: storeId,
              customer_id: r.customerId,
              sale_number: r.number,
              sale_date: r.at,
              delivery_type: 'takeout',
              subtotal: r.subtotal,
              discount: r.discount,
              tax: r.surcharge ?? 0,
              total_amount: r.total,
              status: r.paymentStatus === 'cancelled' ? 'cancelled' : 'delivered',
              payment_method: r.method,
              payment_status: r.paymentStatus,
              paid_at: r.paymentStatus === 'paid' ? r.at : undefined,
              notes: r.notes,
              import_batch_id: batchId,
              created_at: r.at,
              updated_at: r.at,
            });
            for (const item of r.items) {
              itemRows.push({
                sale_id: id,
                product_id: item.productId ?? created.get(normalizeText(item.productName)),
                product_name: item.productName,
                quantity: item.quantity,
                unit_price: item.unitPrice,
                total_price: item.totalPrice,
              });
            }
          }
          await insertChunks(manager, SaleModel, saleRows);
          await insertChunks(manager, SaleItemModel, itemRows);
        }),
    });
    if (!dryRun && (result.records ?? 0) > 0) result.batch_id = batchId;
    return result;
  }

  /** Removes everything one sales-history import created: its orders (and items), and the products it created that no other sale uses. */
  async undoSaleHistory(storeId: string, batchId: string): Promise<{ deleted_sales: number; deleted_products: number }> {
    if (!isUuid(batchId)) throw new Error('Invalid batch id');
    const ds = await createDataSource();
    const counts = await ds.transaction(async (manager) => {
      // aiqfome orders of the batch may have items added by hand, which took stock: give it back before removing them.
      // (Sales-history imports never take stock, so their items are left out.)
      await manager.query(
        `UPDATE products p SET amount = p.amount + x.quantity, updated_at = NOW()
           FROM (SELECT it.product_id, SUM(it.quantity) AS quantity
                   FROM sale_items it
                   JOIN sales s ON s.id = it.sale_id
                   JOIN sale_integrations si ON si.sale_id = s.id
                  WHERE s.store_id = $1 AND s.import_batch_id = $2 AND s.status <> 'cancelled'
                    AND si.origin = 'aiqfome' AND si.origin_data->>'source' = 'aiqfome_csv'
                  GROUP BY it.product_id) x
          WHERE p.id = x.product_id AND p.store_id = $1`,
        [storeId, batchId]
      );
      const sales = await manager.createQueryBuilder().delete().from(SaleModel).where('store_id = :storeId AND import_batch_id = :batchId', { storeId, batchId }).execute();
      const products = await manager
        .createQueryBuilder()
        .delete()
        .from(ProductModel)
        .where('store_id = :storeId AND import_batch_id = :batchId AND NOT EXISTS (SELECT 1 FROM sale_items si WHERE si.product_id = products.id)', { storeId, batchId })
        .execute();
      return { deleted_sales: sales.affected ?? 0, deleted_products: products.affected ?? 0 };
    });
    if (counts.deleted_sales === 0 && counts.deleted_products === 0) throw new Error('Import batch not found');
    return counts;
  }

  /**
   * Imports the aiqfome "relatório de pedidos" (one row per order, no products). Needs an active aiqfome integration.
   * A new order becomes a sale (total = products + delivery) with its marketplace money in sale_integrations; an order
   * imported before is UPDATED when the file changed it (e.g. it was cancelled later), and left alone otherwise. The file
   * is the source of truth for these orders, except for an order corrected by hand (edited_at), which is left alone.
   * The import itself never takes stock and fires no webhooks; items added by hand did take stock, so an order that the
   * file cancels gives it back (and one the file reopens is left to be done by hand).
   * `dry_run` only reports. `batch_id` (undo with undoSaleHistory) covers the orders created by this run.
   */
  async importAiqfomeOrders(storeId: string, rows: AiqfomeOrderRow[], options: { dry_run?: boolean } = {}): Promise<ImportResult> {
    const list = assertRows(rows);
    const dryRun = options.dry_run === true;
    const ds = await createDataSource();

    const integration = await ds.getRepository(IntegrationModel).findOne({ where: { store_id: storeId, type: 'aiqfome', active: true } });
    if (!integration) throw new Error('Active aiqfome integration not found');

    type Line = { row: number; warnings: string[]; data?: AiqfomeOrder; error?: string };
    const lines: Line[] = list.map((raw, index) => ({
      row: Number.isInteger(raw?.row) ? (raw.row as number) : index + 1,
      ...prepareAiqfomeOrder(raw ?? {}),
    }));

    // A file with several "Loja" values was probably exported for another store
    const stores = new Set(lines.filter((l) => l.data?.storeLabel).map((l) => normalizeText(l.data!.storeLabel)));
    if (stores.size > 1) lines.forEach((l) => l.data && !l.warnings.includes('several_stores') && l.warnings.push('several_stores'));

    const problems: ImportProblem[] = [];
    let errors = 0;
    let duplicates = 0;
    let unchanged = 0;
    let withWarnings = 0;
    const seen = new Set<string>();
    const valid: Line[] = [];
    for (const l of lines) {
      if (!l.data) {
        errors++;
        problems.push({ row: l.row, status: 'error', error: l.error, warnings: l.warnings });
      } else if (seen.has(l.data.number)) {
        duplicates++;
        problems.push({ row: l.row, status: 'duplicate', reason: 'repeated_in_file', warnings: l.warnings });
      } else {
        seen.add(l.data.number);
        valid.push(l);
      }
    }

    const batchId = randomUUID();
    const toCreate: Line[] = [];
    const toUpdate: { line: Line; saleId: string; integrationRowId: string; givesStockBack: boolean }[] = [];
    const vanished = new Set<number>();

    try {
      await ds.transaction(async (m) => {
        // One import at a time per integration; the unique index is the backstop
        await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`aiqfome-import:${integration.id}`]);

        const stored = new Map<string, StoredAiqfomeOrder & { sale_id: string; si_id: string; from_file: boolean; edited: boolean; has_items: boolean }>();
        const numbers = valid.map((l) => l.data!.number);
        for (let i = 0; i < numbers.length; i += 1000) {
          const found = await m.query(
            `SELECT si.id AS si_id, si.external_id, s.id AS sale_id, s.status, s.payment_status, s.payment_method, s.delivery_type,
                    s.subtotal, s.delivery_fee, s.total_amount, si.service_fee, si.platform_discount, si.customer_paid,
                    si.platform_fee_rate, si.platform_fee, si.net_amount, si.paid_online,
                    si.origin_data->>'status_raw' AS status_raw, si.origin_data->>'payment_label' AS payment_label,
                    si.origin_data->>'customer_name' AS customer_name,
                    (s.import_batch_id IS NOT NULL AND si.origin_data->>'source' = 'aiqfome_csv') AS from_file,
                    si.edited_at IS NOT NULL AS edited,
                    EXISTS (SELECT 1 FROM sale_items it WHERE it.sale_id = s.id) AS has_items
               FROM sale_integrations si
               JOIN sales s ON s.id = si.sale_id
              WHERE si.integration_id = $1 AND s.store_id = $2 AND si.external_id = ANY($3)`,
            [integration.id, storeId, numbers.slice(i, i + 1000)]
          );
          for (const r of found) stored.set(r.external_id, r);
        }

        for (const l of valid) {
          const order = l.data!;
          const before = stored.get(order.number);
          if (!before) {
            toCreate.push(l);
          } else if (!before.from_file) {
            // A sale typed in FoodiHub with this order number (it may have taken stock): the file never overwrites it
            duplicates++;
            problems.push({ row: l.row, status: 'duplicate', reason: 'exists_not_imported', warnings: l.warnings });
            continue;
          } else if (storedFingerprint(before) === orderFingerprint(order)) {
            unchanged++;
            duplicates++;
            problems.push({ row: l.row, status: 'duplicate', reason: 'unchanged', warnings: l.warnings });
            continue;
          } else if (before.edited) {
            // Corrected by hand in FoodiHub: the correction wins over the file
            duplicates++;
            problems.push({ row: l.row, status: 'duplicate', reason: 'edited_manually', warnings: l.warnings });
            continue;
          } else if (before.has_items && before.status === 'cancelled' && order.status !== 'cancelled') {
            // Reopening would take the items' stock again, which may be short: left to be done by hand
            duplicates++;
            problems.push({ row: l.row, status: 'duplicate', reason: 'reopened_with_items', warnings: l.warnings });
            continue;
          } else {
            if ((before.status_raw ?? '') !== order.statusRaw) l.warnings.push(`status_changed:${before.status_raw ?? ''}->${order.statusRaw}`);
            const givesStockBack = before.has_items && before.status !== 'cancelled' && order.status === 'cancelled';
            if (givesStockBack) l.warnings.push('stock_returned');
            toUpdate.push({ line: l, saleId: before.sale_id, integrationRowId: before.si_id, givesStockBack });
          }
          if (l.warnings.length > 0) {
            withWarnings++;
            problems.push({ row: l.row, status: 'warning', warnings: l.warnings });
          }
        }

        if (dryRun) return;

        const saleRows: Record<string, unknown>[] = [];
        const integrationRows: Record<string, unknown>[] = [];
        for (const { data: o } of toCreate) {
          const id = randomUUID();
          saleRows.push({
            id,
            store_id: storeId,
            sale_number: o!.number,
            sale_date: o!.at,
            delivery_type: o!.deliveryType,
            subtotal: o!.subtotal,
            discount: 0,
            tax: 0,
            delivery_fee: o!.deliveryFee,
            total_amount: o!.total,
            status: o!.status,
            payment_method: o!.paymentMethod,
            payment_status: o!.paymentStatus,
            paid_at: o!.paymentStatus === 'paid' ? o!.at : null,
            import_batch_id: batchId,
            created_at: o!.at,
            updated_at: o!.at,
          });
          integrationRows.push({ sale_id: id, integration_id: integration.id, origin: 'aiqfome', external_id: o!.number, external_order_number: o!.number, ...this.aiqfomeMoney(o!) });
        }
        await insertChunks(m, SaleModel, saleRows);
        await insertChunks(m, SaleIntegrationModel, integrationRows);

        for (const { line, saleId, integrationRowId, givesStockBack } of toUpdate) {
          const o = line.data!;
          const touched = await m.query(
            `UPDATE sales
                SET status = $3, payment_status = $4, payment_method = $5, delivery_type = $6, subtotal = $7,
                    delivery_fee = $8, total_amount = $9,
                    paid_at = CASE WHEN $11::boolean THEN COALESCE(paid_at, $10::timestamp) ELSE paid_at END,
                    updated_at = NOW()
              WHERE id = $1 AND store_id = $2
              RETURNING id`,
            // $11 apart from $4: Postgres refuses one parameter used as varchar (column) and as text (comparison)
            [saleId, storeId, o.status, o.paymentStatus, o.paymentMethod, o.deliveryType, o.subtotal, o.deliveryFee, o.total, o.at, o.paymentStatus === 'paid']
          );
          // The sale was removed meanwhile (an undo of its batch): nothing to update
          if ((Array.isArray(touched[0]) ? touched[0] : touched).length === 0) {
            vanished.add(line.row);
            continue;
          }
          // Items added by hand took stock; the order was cancelled on aiqfome, so it goes back
          if (givesStockBack) await this.giveStockBack(m, storeId, await this.itemStockLines(m, saleId));
          const money = this.aiqfomeMoney(o);
          await m.query(
            `UPDATE sale_integrations
                SET customer_paid = $3, service_fee = $4, platform_discount = $5, platform_fee_rate = $6, platform_fee = $7,
                    net_amount = $8, paid_online = $9, origin_data = $10, sync_status = $11, last_sync = NOW()
              WHERE id = $1 AND integration_id = $2`,
            [integrationRowId, integration.id, money.customer_paid, money.service_fee, money.platform_discount, money.platform_fee_rate,
              money.platform_fee, money.net_amount, money.paid_online, JSON.stringify(money.origin_data), money.sync_status]
          );
        }
      });
    } catch (err) {
      const driver = (err as { driverError?: { code?: string; constraint?: string } }).driverError;
      if (driver?.code === '23505' && driver.constraint === 'uq_sale_integrations_external') {
        // Imports of one integration run one at a time (lock above), so the order was saved some other way meanwhile
        throw new Error('An order of this file was saved at the same time by another request; import again');
      }
      throw err;
    }

    for (const row of vanished) {
      const i = problems.findIndex((p) => p.row === row && p.status === 'warning');
      if (i >= 0) problems.splice(i, 1);
      problems.push({ row, status: 'duplicate', reason: 'removed_meanwhile', warnings: [] });
    }
    problems.sort((a, b) => a.row - b.row);
    const created = toCreate.length;
    return {
      dry_run: dryRun,
      total: list.length,
      created,
      updated: toUpdate.length - vanished.size,
      unchanged,
      duplicates: duplicates + vanished.size,
      errors,
      with_warnings: withWarnings,
      problems: problems.slice(0, MAX_REPORTED_PROBLEMS),
      problems_truncated: problems.length > MAX_REPORTED_PROBLEMS,
      summary: summarize(valid.map((l) => l.data!)) as unknown as Record<string, unknown>,
      ...(!dryRun && created > 0 ? { batch_id: batchId, records: created } : {}),
    };
  }

  // ==================== aiqfome orders: corrections by hand ====================

  /**
   * Corrects an order imported from the aiqfome file (status, payment, service type, values, notes). The order is marked
   * as edited, and the next import of the file leaves it alone. Total = subtotal + delivery; net = total - commission.
   * If the order has items, cancelling gives their stock back and reopening a cancelled order takes it again.
   */
  async editAiqfomeOrder(id: string, storeId: string, data: UpdateAiqfomeOrderRequest): Promise<SaleResponse> {
    const input = data ?? {};
    if (input.status !== undefined && !AIQFOME_EDIT_STATUSES.includes(input.status)) {
      throw new Error(`status must be one of: ${AIQFOME_EDIT_STATUSES.join(', ')}`);
    }
    if (input.payment_method !== undefined && !SALE_PAYMENT_METHODS.includes(input.payment_method)) {
      throw new Error(`payment_method must be one of: ${SALE_PAYMENT_METHODS.join(', ')}`);
    }
    if (input.delivery_type !== undefined && input.delivery_type !== 'delivery' && input.delivery_type !== 'takeout') {
      throw new Error('delivery_type must be one of: delivery, takeout');
    }
    for (const key of ['subtotal', 'delivery_fee', 'platform_fee'] as const) {
      const v = input[key];
      if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > MAX_ORDER_AMOUNT)) {
        throw new Error(`${key} must be a number between 0 and ${MAX_ORDER_AMOUNT}`);
      }
    }
    if (input.notes !== undefined && input.notes !== null && typeof input.notes !== 'string') throw new Error('notes must be text');

    const ds = await createDataSource();
    await ds.transaction(async (m) => {
      const order = await this.lockAiqfomeOrder(m, id, storeId);

      const status = input.status ?? order.status;
      const subtotal = input.subtotal !== undefined ? round2(input.subtotal) : Number(order.subtotal);
      const deliveryFee = input.delivery_fee !== undefined ? round2(input.delivery_fee) : Number(order.delivery_fee);
      const fee = input.platform_fee !== undefined ? round2(input.platform_fee) : money(order.platform_fee);
      const total = round2(subtotal + deliveryFee);
      const net = fee === null ? money(order.net_amount) : round2(total - fee);
      const moneyChanged = subtotal !== Number(order.subtotal) || deliveryFee !== Number(order.delivery_fee) || fee !== money(order.platform_fee);
      const rate = moneyChanged && fee !== null && total > 0 ? round2((fee / total) * 100) : money(order.platform_fee_rate);
      const paymentStatus = status === 'delivered' ? 'paid' : status === 'cancelled' ? 'cancelled' : 'pending';
      const next = {
        status,
        payment_method: input.payment_method ?? order.payment_method,
        delivery_type: input.delivery_type ?? order.delivery_type,
        notes: input.notes !== undefined ? input.notes?.trim() || null : order.notes ?? null,
      };
      const changed =
        moneyChanged ||
        next.status !== order.status ||
        next.payment_method !== order.payment_method ||
        next.delivery_type !== order.delivery_type ||
        next.notes !== (order.notes ?? null);
      if (!changed) return;

      // Items took stock: it follows the order in and out of "cancelled"
      const wasCancelled = order.status === 'cancelled';
      if (wasCancelled !== (status === 'cancelled')) {
        const lines = await this.itemStockLines(m, id);
        if (status === 'cancelled') await this.giveStockBack(m, storeId, lines);
        else await this.takeStock(m, storeId, lines);
      }

      await m.query(
        `UPDATE sales
            SET status = $3, payment_status = $4, payment_method = $5, delivery_type = $6, subtotal = $7, delivery_fee = $8,
                total_amount = $9, notes = $10,
                paid_at = CASE WHEN $11::boolean THEN COALESCE(paid_at, sale_date) ELSE paid_at END,
                updated_at = NOW()
          WHERE id = $1 AND store_id = $2`,
        [id, storeId, status, paymentStatus, next.payment_method, next.delivery_type, subtotal, deliveryFee, total, next.notes, paymentStatus === 'paid']
      );
      await m.query(
        `UPDATE sale_integrations
            SET platform_fee = $2, platform_fee_rate = $3, net_amount = $4, sync_status = $5, edited_at = NOW()
          WHERE id = $1`,
        [order.si_id, fee, rate, net, status === 'cancelled' ? 'cancelled' : 'synced']
      );
    });
    return this.getSale(id, storeId);
  }

  /**
   * Unit price of a product in a sale, by its price mode (services/pricing.ts). Tiers look at the quantity of
   * the product summed over every line of the sale, so every line of a product gets the same price.
   */
  private async pricer(db: Sql, storeId: string, lines: { item: CreateSaleItemRequest; product: ProductModel }[]): Promise<(product: ProductModel, sent?: unknown) => number> {
    const tiered = lines.filter((l) => l.product.price_mode === 'tiered').map((l) => l.product.id);
    const tiers = await findPriceTiers(db, storeId, [...new Set(tiered)]);
    const qty = quantityByProduct(lines.map((l) => ({ product_id: l.product.id, quantity: l.item.quantity })));
    return (product, sent) => unitPriceFor(product, tiers.get(product.id) ?? [], qty.get(product.id) ?? 0, sent);
  }

  /**
   * Sets the products of an aiqfome order (the file does not carry them). Replaces the current items: their stock goes
   * back and the new items take stock, like a sale at the counter. A product (and size) that was already in the order
   * keeps the name and unit price saved back then; only products added now take the catalog price (by its price mode,
   * see pricer). Less an optional discount_percent per item (aiqfome promotions); the order total stays the aiqfome one.
   * Not for cancelled orders.
   */
  async setAiqfomeItems(id: string, storeId: string, items: CreateSaleItemRequest[]): Promise<SaleResponse> {
    if (!Array.isArray(items)) throw new Error('items must be a list');
    if (items.length > MAX_ORDER_ITEMS) throw new Error(`An order can have at most ${MAX_ORDER_ITEMS} items`);
    const q = await this.ensureQueries();

    const wanted: { item: CreateSaleItemRequest; product: ProductModel; discount: number; factor: number }[] = [];
    for (const item of items) {
      if (!item || typeof item.product_id !== 'string') throw new Error('Each item needs a product_id');
      if (!Number.isInteger(item.quantity) || item.quantity <= 0) throw new Error('Item quantity must be a positive integer');
      const discount = item.discount_percent ?? 0;
      if (typeof discount !== 'number' || !Number.isFinite(discount) || discount < 0 || discount > 100) {
        throw new Error('discount_percent must be a number between 0 and 100');
      }
      const product = await q.findProductById(item.product_id, storeId);
      if (!product) throw new Error('Product not found');
      let factor = 1;
      if (item.product_size_id) {
        const size = await q.findProductSize(item.product_size_id, product.id, storeId);
        if (!size) throw new Error('Product size not found');
        factor = Number(size.recipe_factor ?? 1);
      }
      wanted.push({ item, product, discount, factor });
    }

    const ds = await createDataSource();
    await ds.transaction(async (m) => {
      const order = await this.lockAiqfomeOrder(m, id, storeId);
      if (order.status === 'cancelled') throw new Error('Cancelled sales cannot be changed');

      // Snapshot of what the order already had: a later catalog price change must not reprice it
      const saved: { product_id: string; product_size_id: string | null; product_name: string; unit_price: string; unit_cost: string | null }[] =
        await m.query('SELECT product_id, product_size_id, product_name, unit_price, unit_cost FROM sale_items WHERE sale_id = $1', [id]);
      const keyOf = (productId: string, sizeId?: string | null) => `${productId}|${sizeId || ''}`;
      const before = new Map(saved.map((r) => [keyOf(r.product_id, r.product_size_id), r]));
      const costs = await findProductCosts(m, storeId, wanted.map((w) => w.product.id));
      const priceOf = await this.pricer(m, storeId, wanted);

      const rows: Partial<SaleItemModel>[] = wanted.map(({ item, product, discount, factor }) => {
        const old = before.get(keyOf(product.id, item.product_size_id));
        // a product deactivated after it went into the order can stay; it just cannot be added now
        if (!old && !product.active) throw new Error(`Product "${product.name}" is inactive`);
        // an 'open' product without a sent price takes the suggestion: the aiqfome total does not depend on the items
        const unit = old
          ? Number(old.unit_price)
          : product.price_mode === 'open' && item.unit_price == null ? Number(product.price) : priceOf(product, item.unit_price);
        return {
          product_id: product.id,
          product_size_id: item.product_size_id || undefined,
          product_name: old ? old.product_name : product.name,
          quantity: item.quantity,
          unit_price: unit,
          unit_cost: old ? (old.unit_cost === null ? null : Number(old.unit_cost)) : sizedCost(costs.get(product.id), factor),
          discount_percent: round2(discount),
          total_price: round2(unit * item.quantity * (1 - round2(discount) / 100)),
          notes: typeof item.notes === 'string' && item.notes.trim() ? item.notes.trim() : undefined,
        };
      });

      // Back first, then take: keeping a product in the list must not fail for lack of stock
      await this.giveStockBack(m, storeId, await this.itemStockLines(m, id));
      await m.query('DELETE FROM sale_items WHERE sale_id = $1', [id]);
      if (rows.length > 0) {
        await m.save(SaleItemModel, m.create(SaleItemModel, rows.map((r) => ({ ...r, sale_id: id }))));
        await this.takeStock(m, storeId, rows.map((r) => ({ product_id: r.product_id!, quantity: Number(r.quantity) })));
      }
      await m.query('UPDATE sales SET updated_at = NOW() WHERE id = $1 AND store_id = $2', [id, storeId]);
    });
    return this.getSale(id, storeId);
  }

  /** Links an aiqfome order to a customer of the store (null unlinks). The file only has the first name. */
  async setAiqfomeCustomer(id: string, storeId: string, customerId: string | null): Promise<SaleResponse> {
    if (customerId !== null && typeof customerId !== 'string') throw new Error('customer_id must be an id or null');
    const q = await this.ensureQueries();
    if (customerId) {
      const customer = await q.findCustomerById(customerId, storeId);
      if (!customer) throw new Error('Customer not found');
    }
    const ds = await createDataSource();
    await ds.transaction(async (m) => {
      await this.lockAiqfomeOrder(m, id, storeId);
      await m.query('UPDATE sales SET customer_id = $3, updated_at = NOW() WHERE id = $1 AND store_id = $2', [id, storeId, customerId]);
    });
    return this.getSale(id, storeId);
  }

  /**
   * Loads and locks an order imported from the aiqfome file. Takes the import lock of its integration first, so a
   * correction never interleaves with an import of the file.
   */
  private async lockAiqfomeOrder(m: EntityManager, id: string, storeId: string): Promise<LockedAiqfomeOrder> {
    if (!isUuid(id)) throw new Error('Sale not found');
    const found = await m.query(
      `SELECT si.integration_id, (s.import_batch_id IS NOT NULL AND si.origin = 'aiqfome' AND si.origin_data->>'source' = 'aiqfome_csv') AS from_file
         FROM sales s LEFT JOIN sale_integrations si ON si.sale_id = s.id
        WHERE s.id = $1 AND s.store_id = $2`,
      [id, storeId]
    );
    if (found.length === 0) throw new Error('Sale not found');
    if (!found[0].from_file) throw new Error('Only orders imported from the aiqfome file can be changed here');

    await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`aiqfome-import:${found[0].integration_id}`]);
    const rows = await m.query(
      `SELECT s.status, s.payment_method, s.delivery_type, s.subtotal, s.delivery_fee, s.notes,
              si.id AS si_id, si.platform_fee, si.platform_fee_rate, si.net_amount
         FROM sales s JOIN sale_integrations si ON si.sale_id = s.id
        WHERE s.id = $1 AND s.store_id = $2
          FOR UPDATE OF s, si`,
      [id, storeId]
    );
    // Removed between the two reads (an undo of its import)
    if (rows.length === 0) throw new Error('Sale not found');
    return rows[0];
  }

  private async itemStockLines(m: EntityManager, saleId: string): Promise<{ product_id: string; quantity: number; name: string }[]> {
    const rows = await m.query(
      'SELECT product_id, SUM(quantity)::int AS quantity, MAX(product_name) AS name FROM sale_items WHERE sale_id = $1 GROUP BY product_id',
      [saleId]
    );
    return rows.map((r: { product_id: string; quantity: number; name: string }) => ({ ...r, quantity: Number(r.quantity) }));
  }

  private async giveStockBack(m: EntityManager, storeId: string, lines: { product_id: string; quantity: number }[]): Promise<void> {
    for (const l of lines) {
      await m.query('UPDATE products SET amount = amount + $1, updated_at = NOW() WHERE id = $2 AND store_id = $3', [l.quantity, l.product_id, storeId]);
    }
  }

  /** Takes stock atomically; one product short fails the whole change (the transaction rolls back). */
  private async takeStock(m: EntityManager, storeId: string, lines: { product_id: string; quantity: number; name?: string }[]): Promise<void> {
    for (const l of lines) {
      const result = await m.query(
        'UPDATE products SET amount = amount - $1, updated_at = NOW() WHERE id = $2 AND store_id = $3 AND amount >= $1 RETURNING name',
        [l.quantity, l.product_id, storeId]
      );
      const rows = Array.isArray(result[0]) ? result[0] : result;
      if (rows.length === 0) {
        const [p] = await m.query('SELECT name FROM products WHERE id = $1 AND store_id = $2', [l.product_id, storeId]);
        throw new Error(`Insufficient stock for product "${p?.name ?? l.name ?? l.product_id}"`);
      }
    }
  }

  /** Orders imported from the aiqfome file are corrected through editAiqfomeOrder, which marks them for the next import. */
  private assertNotFromAiqfomeFile(sale: SaleModel): void {
    const integration = (sale.integrations as SaleIntegrationModel[] | undefined)?.[0];
    if (integration?.origin === 'aiqfome' && (integration.origin_data as { source?: string } | undefined)?.source === 'aiqfome_csv') {
      throw new Error('Orders imported from aiqfome are updated by importing the file again');
    }
  }

  /** The sale_integrations columns of an aiqfome order. */
  private aiqfomeMoney(o: AiqfomeOrder) {
    return {
      customer_paid: o.customerPaid,
      service_fee: o.serviceFee,
      platform_discount: o.platformDiscount,
      platform_fee_rate: o.feeRate,
      platform_fee: o.fee,
      net_amount: o.net,
      paid_online: o.paidOnline,
      origin_data: o.originData,
      sync_status: o.status === 'cancelled' ? ('cancelled' as const) : ('synced' as const),
      last_sync: new Date(),
    };
  }

  /** Queues webhook events; a failure here must never break the sale itself. */
  private async emit(storeId: string, type: WebhookEventType, sale: SaleResponse): Promise<void> {
    try {
      await this.dispatcher.enqueue(storeId, type, sale);
    } catch (err) {
      console.error(`Failed to queue ${type} webhook for sale ${sale.id}:`, err);
    }
  }

  private mapItem(i: SaleItemModel): SaleItemResponse {
    return {
      id: i.id,
      sale_id: i.sale_id,
      product_id: i.product_id,
      product_size_id: i.product_size_id,
      product_name: i.product_name,
      quantity: Number(i.quantity),
      unit_price: Number(i.unit_price),
      unit_cost: i.unit_cost == null ? null : Number(i.unit_cost),
      discount_percent: Number(i.discount_percent ?? 0),
      total_price: Number(i.total_price),
      notes: i.notes,
    };
  }

  private mapIntegration(i: SaleIntegrationModel): SaleIntegrationResponse {
    return {
      id: i.id,
      sale_id: i.sale_id,
      integration_id: i.integration_id,
      origin: i.origin,
      external_id: i.external_id,
      external_order_number: i.external_order_number,
      origin_data: i.origin_data,
      sync_status: i.sync_status,
      last_sync: i.last_sync,
      customer_paid: money(i.customer_paid),
      service_fee: money(i.service_fee),
      platform_discount: money(i.platform_discount),
      platform_fee_rate: money(i.platform_fee_rate),
      platform_fee: money(i.platform_fee),
      net_amount: money(i.net_amount),
      paid_online: i.paid_online ?? null,
      edited_at: i.edited_at ?? null,
    };
  }

  private mapSale(s: SaleModel): SaleResponse {
    const integration = (s.integrations as SaleIntegrationModel[] | undefined)?.[0];
    return {
      id: s.id,
      store_id: s.store_id,
      customer_id: s.customer_id,
      sale_number: s.sale_number,
      sale_date: s.sale_date,
      delivery_type: s.delivery_type,
      delivery_address: s.delivery_address,
      subtotal: Number(s.subtotal),
      discount: Number(s.discount),
      tax: Number(s.tax),
      delivery_fee: Number(s.delivery_fee ?? 0),
      total_amount: Number(s.total_amount),
      status: s.status,
      payment_method: s.payment_method,
      payment_status: s.payment_status,
      installments: s.installments ?? 1,
      paid_at: s.paid_at,
      notes: s.notes,
      created_by: s.created_by,
      items: (s.items as SaleItemModel[] | undefined)?.map((i) => this.mapItem(i)),
      integration: integration ? this.mapIntegration(integration) : undefined,
      created_at: s.created_at,
      updated_at: s.updated_at,
    };
  }
}

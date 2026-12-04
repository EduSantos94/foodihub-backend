import { randomUUID } from 'crypto';
import { Repository } from 'typeorm';
import { createDataSource } from '../database/connection.js';
import { SaleModel } from '../database/models/SaleModel.js';
import { SaleItemModel } from '../database/models/SaleItemModel.js';
import { SaleIntegrationModel } from '../database/models/SaleIntegrationModel.js';
import { SaleQueries } from '../database/queries/SaleQueries.js';
import { CustomerModel } from '../database/models/CustomerModel.js';
import { ProductModel } from '../database/models/ProductModel.js';
import { insertChunks } from '../database/queries/bulkInsert.js';
import { assertRows, ImportProblem, ImportResult, MAX_REPORTED_PROBLEMS, normalizeText, parseDate, runGroupedImport } from './importCommon.js';
import { AiqfomeOrder, AiqfomeOrderRow, orderFingerprint, prepareAiqfomeOrder, StoredAiqfomeOrder, storedFingerprint, summarize } from './aiqfomeOrderImport.js';
import { IntegrationModel } from '../database/models/IntegrationModel.js';
import { buildSale, CatalogProduct, prepareSaleLine, SaleHistoryRow, SaleLine, SaleRecord, saleKeys } from './saleHistoryImport.js';
import { WebhookDispatcher, WebhookEventType } from './WebhookDispatcher.js';
import {
  CreateSaleRequest,
  UpdateSaleRequest,
  SaleResponse,
  SaleItemResponse,
  SaleIntegrationResponse,
  PaginatedResponse,
  PaginationQuery,
  SaleStatus,
} from '../types/index.js';

const round2 = (n: number): number => Math.round(n * 100) / 100;
/** NUMERIC columns arrive as text; NULL stays null. */
const money = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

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

    // Build items with a snapshot of name and price; validate each product belongs to the store
    const items: Partial<SaleItemModel>[] = [];
    for (const item of data.items) {
      if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
        throw new Error('Item quantity must be a positive integer');
      }

      const product = await q.findProductById(item.product_id, storeId);
      if (!product) throw new Error('Product not found');
      if (!product.active) throw new Error(`Product "${product.name}" is inactive`);

      if (item.product_size_id) {
        const size = await q.findProductSize(item.product_size_id, product.id, storeId);
        if (!size) throw new Error('Product size not found');
      }

      const unit_price = Number(product.price);
      items.push({
        product_id: product.id,
        product_size_id: item.product_size_id,
        product_name: product.name,
        quantity: item.quantity,
        unit_price,
        total_price: round2(unit_price * item.quantity),
        notes: item.notes,
      });
    }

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

  async listSales(
    storeId: string,
    query: PaginationQuery & { status?: SaleStatus }
  ): Promise<PaginatedResponse<SaleResponse>> {
    const q = await this.ensureQueries();
    const page = query.page || 1;
    const limit = query.limit || 10;
    const skip = (page - 1) * limit;

    const [sales, total] = await q.findAllByStore(storeId, query.status, skip, limit);
    return {
      data: sales.map((s) => this.mapSale(s)),
      pagination: { page, limit, total, total_pages: Math.ceil(total / limit) },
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
              tax: 0,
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
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(batchId)) throw new Error('Invalid batch id');
    const ds = await createDataSource();
    const counts = await ds.transaction(async (manager) => {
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
   * is the source of truth for these orders: they never touched stock, so no stock and no webhooks are involved.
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
    const toUpdate: { line: Line; saleId: string; integrationRowId: string }[] = [];
    const vanished = new Set<number>();

    try {
      await ds.transaction(async (m) => {
        // One import at a time per integration; the unique index is the backstop
        await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`aiqfome-import:${integration.id}`]);

        const stored = new Map<string, StoredAiqfomeOrder & { sale_id: string; si_id: string; from_file: boolean }>();
        const numbers = valid.map((l) => l.data!.number);
        for (let i = 0; i < numbers.length; i += 1000) {
          const found = await m.query(
            `SELECT si.id AS si_id, si.external_id, s.id AS sale_id, s.status, s.payment_status, s.payment_method, s.delivery_type,
                    s.subtotal, s.delivery_fee, s.total_amount, si.service_fee, si.platform_discount, si.customer_paid,
                    si.platform_fee_rate, si.platform_fee, si.net_amount, si.paid_online,
                    si.origin_data->>'status_raw' AS status_raw, si.origin_data->>'payment_label' AS payment_label,
                    si.origin_data->>'customer_name' AS customer_name,
                    (s.import_batch_id IS NOT NULL AND si.origin_data->>'source' = 'aiqfome_csv') AS from_file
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
          } else {
            if ((before.status_raw ?? '') !== order.statusRaw) l.warnings.push(`status_changed:${before.status_raw ?? ''}->${order.statusRaw}`);
            toUpdate.push({ line: l, saleId: before.sale_id, integrationRowId: before.si_id });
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

        for (const { line, saleId, integrationRowId } of toUpdate) {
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

  /** Orders imported from the aiqfome file follow the file: a change made here would be undone by the next import. */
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

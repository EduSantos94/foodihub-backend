import { Repository, EntityManager } from 'typeorm';
import { applySearch, normalizeSql } from '../../utils/search.js';
import { SaleModel } from '../models/SaleModel.js';
import { SaleItemModel } from '../models/SaleItemModel.js';
import { SaleIntegrationModel } from '../models/SaleIntegrationModel.js';
import { ProductModel } from '../models/ProductModel.js';
import { ProductSizeModel } from '../models/ProductSizeModel.js';
import { CustomerModel } from '../models/CustomerModel.js';
import { IntegrationModel } from '../models/IntegrationModel.js';

export interface StockLine {
  product_id: string;
  quantity: number;
}

export class SaleQueries {
  constructor(private saleRepository: Repository<SaleModel>) {}

  private get manager(): EntityManager {
    return this.saleRepository.manager;
  }

  // ==================== Lookups (store-scoped) ====================

  async findProductById(id: string, storeId: string): Promise<ProductModel | null> {
    return this.manager.getRepository(ProductModel).findOne({
      where: { id, store_id: storeId },
    });
  }

  async findProductSize(id: string, productId: string, storeId: string): Promise<ProductSizeModel | null> {
    return this.manager.getRepository(ProductSizeModel).findOne({
      where: { id, product_id: productId, store_id: storeId },
    });
  }

  async findCustomerById(id: string, storeId: string): Promise<CustomerModel | null> {
    return this.manager.getRepository(CustomerModel).findOne({
      where: { id, store_id: storeId },
    });
  }

  async findIntegrationById(id: string, storeId: string): Promise<IntegrationModel | null> {
    return this.manager.getRepository(IntegrationModel).findOne({
      where: { id, store_id: storeId },
    });
  }

  // ==================== Sales ====================

  /**
   * Creates the sale, its items and (optionally) the integration record, and
   * decrements products.amount atomically. Rolls back if any product has
   * insufficient stock.
   */
  async createSaleWithItems(
    saleData: Partial<SaleModel>,
    items: Partial<SaleItemModel>[],
    integration?: Partial<SaleIntegrationModel>
  ): Promise<string> {
    return this.manager.transaction(async (tx) => {
      const sale = await tx.save(SaleModel, tx.create(SaleModel, saleData));

      await tx.save(
        SaleItemModel,
        tx.create(SaleItemModel, items.map((i) => ({ ...i, sale_id: sale.id })))
      );

      await this.decrementStock(tx, saleData.store_id!, items as StockLine[]);

      if (integration) {
        await tx.save(
          SaleIntegrationModel,
          tx.create(SaleIntegrationModel, { ...integration, sale_id: sale.id })
        );
      }

      return sale.id;
    });
  }

  async findSaleById(id: string, storeId: string): Promise<SaleModel | null> {
    return this.saleRepository.findOne({
      where: { id, store_id: storeId },
      relations: ['items', 'integrations'],
    });
  }

  /**
   * Lists the store's sales, newest first. `search` matches the sale number, the linked customer's name,
   * and the aiqfome order number or customer name (no accents/case).
   */
  async findAllByStore(
    storeId: string,
    status: string | undefined,
    skip = 0,
    take = 10,
    filters: { customerId?: string; search?: string } = {}
  ): Promise<[SaleModel[], number]> {
    const qb = this.saleRepository
      .createQueryBuilder('s')
      .leftJoinAndSelect('s.items', 'items')
      .leftJoinAndSelect('s.integrations', 'integrations')
      .where('s.store_id = :storeId', { storeId });
    if (status) qb.andWhere('s.status = :status', { status });
    if (filters.customerId) qb.andWhere('s.customer_id = :customerId', { customerId: filters.customerId });
    // every word must match: sale number, linked customer's name, aiqfome customer name or order number
    applySearch(qb, filters.search, [
      's.sale_number',
      (w) => `EXISTS (SELECT 1 FROM customers c WHERE c.id = s.customer_id AND c.store_id = s.store_id
                AND ${normalizeSql("c.first_name || ' ' || COALESCE(c.last_name, '')")} LIKE :${w})`,
      (w) => `EXISTS (SELECT 1 FROM sale_integrations si WHERE si.sale_id = s.id
                AND (${normalizeSql("COALESCE(si.origin_data->>'customer_name', '')")} LIKE :${w}
                  OR ${normalizeSql("COALESCE(si.external_order_number, '')")} LIKE :${w}
                  OR ${normalizeSql("COALESCE(si.external_id, '')")} LIKE :${w}))`,
    ]);
    // id breaks ties so that paging never repeats or skips a sale with the same date
    return qb.orderBy('s.sale_date', 'DESC').addOrderBy('s.id', 'DESC').skip(skip).take(take).getManyAndCount();
  }

  /** First and last name of the given customers of the store, by id (soft-deleted ones included). */
  async findCustomerNames(storeId: string, ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const rows: { id: string; name: string }[] = await this.saleRepository.query(
      `SELECT id, TRIM(first_name || ' ' || COALESCE(last_name, '')) AS name
         FROM customers WHERE store_id = $1 AND id = ANY($2::uuid[])`,
      [storeId, ids]
    );
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  /** Order totals of one customer: everything except cancelled orders counts as an order. */
  async customerSummary(storeId: string, customerId: string) {
    const [row] = await this.saleRepository.query(
      `SELECT COUNT(*) FILTER (WHERE status <> 'cancelled')::int AS orders,
              COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancelled,
              COALESCE(SUM(total_amount) FILTER (WHERE status <> 'cancelled'), 0) AS total_spent,
              COALESCE(SUM(total_amount) FILTER (WHERE status <> 'cancelled' AND payment_status = 'pending'), 0) AS pending_amount,
              MIN(sale_date) FILTER (WHERE status <> 'cancelled') AS first_order_at,
              MAX(sale_date) FILTER (WHERE status <> 'cancelled') AS last_order_at
         FROM sales WHERE store_id = $1 AND customer_id = $2`,
      [storeId, customerId]
    );
    return row;
  }

  /** How a customer buys (orders not cancelled): by channel, by payment method, and the products bought most. */
  async customerHabits(storeId: string, customerId: string) {
    const scope = `s.store_id = $1 AND s.customer_id = $2 AND s.status <> 'cancelled'`;
    const [channels, payments, products] = await Promise.all([
      this.saleRepository.query(
        `SELECT COALESCE(si.origin, 'store') AS channel, COUNT(*)::int AS orders, SUM(s.total_amount) AS total
           FROM sales s LEFT JOIN sale_integrations si ON si.sale_id = s.id
          WHERE ${scope} GROUP BY 1 ORDER BY orders DESC, channel`,
        [storeId, customerId]
      ),
      this.saleRepository.query(
        `SELECT s.payment_method AS method, COUNT(*)::int AS orders
           FROM sales s WHERE ${scope} GROUP BY 1 ORDER BY orders DESC, method`,
        [storeId, customerId]
      ),
      this.saleRepository.query(
        `SELECT i.product_id, (ARRAY_AGG(i.product_name ORDER BY s.sale_date DESC))[1] AS name,
                SUM(i.quantity)::int AS quantity, COUNT(DISTINCT s.id)::int AS orders
           FROM sales s JOIN sale_items i ON i.sale_id = s.id
          WHERE ${scope} GROUP BY i.product_id ORDER BY quantity DESC, name LIMIT 5`,
        [storeId, customerId]
      ),
    ]);
    return { channels, payments, products };
  }

  async updateSale(id: string, storeId: string, data: Partial<SaleModel>): Promise<SaleModel | null> {
    await this.saleRepository.update({ id, store_id: storeId }, data);
    return this.findSaleById(id, storeId);
  }

  /**
   * Cancels a sale and gives the sold quantities back to products.amount.
   */
  async cancelSale(id: string, storeId: string, items: StockLine[]): Promise<void> {
    await this.manager.transaction(async (tx) => {
      await tx.update(
        SaleModel,
        { id, store_id: storeId },
        { status: 'cancelled', payment_status: 'cancelled', updated_at: new Date() }
      );

      for (const item of items) {
        await tx.query(
          'UPDATE products SET amount = amount + $1, updated_at = NOW() WHERE id = $2 AND store_id = $3',
          [item.quantity, item.product_id, storeId]
        );
      }

      await tx.update(SaleIntegrationModel, { sale_id: id }, { sync_status: 'pending' });
    });
  }

  // ==================== Stock ====================

  private async decrementStock(tx: EntityManager, storeId: string, items: StockLine[]): Promise<void> {
    for (const item of items) {
      const result = await tx.query(
        'UPDATE products SET amount = amount - $1, updated_at = NOW() WHERE id = $2 AND store_id = $3 AND amount >= $1 RETURNING id',
        [item.quantity, item.product_id, storeId]
      );
      // pg returns [rows, rowCount] for UPDATE ... RETURNING through TypeORM
      const rows = Array.isArray(result[0]) ? result[0] : result;
      if (rows.length === 0) throw new Error('Insufficient stock for product ' + item.product_id);
    }
  }
}

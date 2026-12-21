import { Sql } from './recipeQueries.js';
import { CARD_FEE_PERCENT, CARD_GROSS, IS_CARD_SALE, localDate, saleDayBetween } from './salesSql.js';

/**
 * Estimated profit of store $1 for the sales whose Brasília day is between $2 and $3. The cost is the snapshot kept on
 * each sale item (`sale_items.unit_cost`). NUMERIC values come back as strings.
 */

export interface ProfitMonthRow {
  month: string;
  sales: number;
  revenue: string;
  cost: string;
  revenue_with_cost: string;
  marketplace_fees: string;
  card_fees: string;
}

/**
 * Profit figures per Brasília month (`YYYY-MM`), only months with sales. Cancelled sales stay out of the revenue and
 * the cost, but the aiqfome commission of a cancelled order counts (aiqfome charges it anyway). The card fee uses the
 * store's current fee %.
 */
export async function findProfitByMonth(db: Sql, storeId: string, from: string, to: string): Promise<ProfitMonthRow[]> {
  return db.query(
    `WITH sale AS (
       SELECT s.id, s.status <> 'cancelled' AS counted, s.total_amount,
              to_char(${localDate('s.sale_date')}, 'YYYY-MM') AS month,
              CASE WHEN si.origin = 'aiqfome' THEN si.platform_fee END AS marketplace_fee,
              CASE WHEN ${IS_CARD_SALE} THEN ${CARD_GROSS} * ${CARD_FEE_PERCENT} / 100 END AS card_fee
         FROM sales s
         JOIN stores st ON st.id = s.store_id
         LEFT JOIN sale_integrations si ON si.sale_id = s.id
        WHERE s.store_id = $1 AND ${saleDayBetween('$2', '$3')}
     ), items AS (
       SELECT sale.month, SUM(i.quantity * i.unit_cost) AS cost, SUM(i.total_price) AS revenue_with_cost
         FROM sale
         JOIN sale_items i ON i.sale_id = sale.id
        WHERE sale.counted AND i.unit_cost IS NOT NULL
        GROUP BY sale.month
     )
     SELECT t.month, t.sales, t.revenue, COALESCE(items.cost, 0) AS cost,
            COALESCE(items.revenue_with_cost, 0) AS revenue_with_cost, t.marketplace_fees, t.card_fees
       FROM (SELECT month,
                    COUNT(*) FILTER (WHERE counted)::int AS sales,
                    COALESCE(SUM(total_amount) FILTER (WHERE counted), 0) AS revenue,
                    COALESCE(SUM(marketplace_fee), 0) AS marketplace_fees,
                    COALESCE(SUM(card_fee), 0) AS card_fees
               FROM sale
              GROUP BY month) t
       LEFT JOIN items ON items.month = t.month
      ORDER BY t.month`,
    [storeId, from, to]
  );
}

export interface ProfitProductRow {
  product_id: string;
  name: string;
  quantity: number;
  revenue: string;
  cost: string;
  has_cost: boolean;
}

/**
 * Items of the non-cancelled sales grouped by product: the products with a cost on every item first, then by
 * profit (revenue − known cost). The name is the latest snapshot on the items, or the product's current name.
 */
export async function findProfitByProduct(db: Sql, storeId: string, from: string, to: string, limit: number): Promise<ProfitProductRow[]> {
  return db.query(
    `SELECT i.product_id,
            COALESCE((ARRAY_AGG(i.product_name ORDER BY s.sale_date DESC) FILTER (WHERE i.product_name IS NOT NULL))[1], p.name) AS name,
            SUM(i.quantity)::int AS quantity,
            SUM(i.total_price) AS revenue,
            COALESCE(SUM(i.quantity * i.unit_cost), 0) AS cost,
            BOOL_AND(i.unit_cost IS NOT NULL) AS has_cost
       FROM sales s
       JOIN sale_items i ON i.sale_id = s.id
       JOIN products p ON p.id = i.product_id
      WHERE s.store_id = $1 AND s.status <> 'cancelled' AND ${saleDayBetween('$2', '$3')}
      GROUP BY i.product_id, p.name
      ORDER BY has_cost DESC, SUM(i.total_price) - COALESCE(SUM(i.quantity * i.unit_cost), 0) DESC, i.product_id
      LIMIT $4`,
    [storeId, from, to, limit]
  );
}

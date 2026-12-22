import { createDataSource } from '../database/connection.js';
import { findProfitByMonth, findProfitByProduct, ProfitMonthRow } from '../database/queries/reportQueries.js';
import { ProfitReportResponse, ProfitSummary } from '../types/index.js';
import { round2 } from './importCommon.js';
import { addMonths, daysBetween, monthEnd, parsePeriod, proratedFixedCost, today } from './period.js';
import { findFixedCostsMonthly } from '../database/queries/FixedCostQueries.js';
import { IN_LAST_30_DAYS, localDate } from '../database/queries/salesSql.js';

const SALE_DAY = localDate('s.sale_date');

const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const percent = (part: number, whole: number) => (whole > 0 ? round2((part / whole) * 100) : null);

const MAX_PERIOD_DAYS = 366;
const MONTHS = 6;
const TOP_PRODUCTS = 15;

/** Adds up month rows of findProfitByMonth into the profit figures of the period. */
function summarize(rows: ProfitMonthRow[]): ProfitSummary {
  const sum = (key: keyof ProfitMonthRow) => round2(rows.reduce((s, r) => s + num(r[key]), 0));
  const revenue = sum('revenue');
  const cost = sum('cost');
  const revenueWithCost = sum('revenue_with_cost');
  const marketplaceFees = sum('marketplace_fees');
  const cardFees = sum('card_fees');
  const profit = round2(revenue - cost - marketplaceFees - cardFees);
  return {
    sales: sum('sales'),
    revenue,
    cost,
    revenue_with_cost: revenueWithCost,
    revenue_without_cost: Math.max(0, round2(revenue - revenueWithCost)),
    marketplace_fees: marketplaceFees,
    card_fees: cardFees,
    profit,
    margin_percent: percent(profit, revenue),
    products_margin_percent: percent(revenueWithCost - cost, revenueWithCost),
  };
}

/** Reads the vw_* report views (last 30 days) and the stock tables. Everything is filtered by store. */
export class ReportService {
  private async query<T = any>(sql: string, params: unknown[]): Promise<T[]> {
    const ds = await createDataSource();
    return ds.query(sql, params);
  }

  async overview(storeId: string) {
    const [byStatus, daily, topProducts, lowProducts, supplies, integrations, errors] = await Promise.all([
      this.query(
        'SELECT status, total_sales, total_revenue, avg_value FROM vw_sales_by_status WHERE store_id = $1 ORDER BY total_sales DESC',
        [storeId]
      ),
      this.query(
        `SELECT to_char(${SALE_DAY}, 'YYYY-MM-DD') AS date, COUNT(*) AS total_sales, SUM(s.total_amount) AS revenue
           FROM sales s
          WHERE s.store_id = $1 AND s.status <> 'cancelled' AND ${IN_LAST_30_DAYS}
          GROUP BY 1
          ORDER BY 1`,
        [storeId]
      ),
      this.query(
        'SELECT product_id, name, total_quantity, total_revenue, num_sales FROM vw_top_products WHERE store_id = $1 LIMIT 10',
        [storeId]
      ),
      this.query(
        'SELECT id, name, amount FROM products WHERE store_id = $1 AND active = true ORDER BY amount ASC, name ASC LIMIT 10',
        [storeId]
      ),
      this.query(
        'SELECT supply_id, name, unit_measure, amount, next_expiry_date FROM vw_supplies_stock WHERE store_id = $1 LIMIT 10',
        [storeId]
      ),
      this.query(
        'SELECT integration_id, name, type, status, pending_events, last_event, last_sync, last_error FROM vw_integration_status WHERE store_id = $1 ORDER BY name',
        [storeId]
      ),
      this.query(
        `SELECT id, integration_name, event_type, status, attempt_count, response_status, created_at, next_retry
           FROM vw_webhook_errors WHERE store_id = $1 LIMIT 10`,
        [storeId]
      ),
    ]);

    const counted = byStatus.filter((r) => r.status !== 'cancelled');
    const total_sales = counted.reduce((s, r) => s + num(r.total_sales), 0);
    const total_revenue = counted.reduce((s, r) => s + num(r.total_revenue), 0);

    return {
      period_days: 30,
      summary: {
        total_sales,
        total_revenue,
        avg_ticket: total_sales > 0 ? Math.round((total_revenue / total_sales) * 100) / 100 : 0,
        cancelled_sales: byStatus.filter((r) => r.status === 'cancelled').reduce((s, r) => s + num(r.total_sales), 0),
      },
      sales_by_status: byStatus.map((r) => ({
        status: r.status,
        total_sales: num(r.total_sales),
        total_revenue: num(r.total_revenue),
        avg_value: num(r.avg_value),
      })),
      daily: daily.map((r) => ({ date: r.date, total_sales: num(r.total_sales), revenue: num(r.revenue) })),
      top_products: topProducts.map((r) => ({
        product_id: r.product_id,
        name: r.name,
        total_quantity: num(r.total_quantity),
        total_revenue: num(r.total_revenue),
        num_sales: num(r.num_sales),
      })),
      low_stock_products: lowProducts.map((r) => ({ id: r.id, name: r.name, amount: num(r.amount) })),
      low_stock_supplies: supplies.map((r) => ({
        supply_id: r.supply_id,
        name: r.name,
        unit_measure: r.unit_measure,
        amount: num(r.amount),
        next_expiry_date: r.next_expiry_date,
      })),
      integrations: integrations.map((r) => ({ ...r, pending_events: num(r.pending_events) })),
      webhook_errors: errors,
    };
  }

  /**
   * Estimated profit of a period (default: the first day of the month of `to` to today, in Brasília): revenue − cost
   * of the items (snapshot) − aiqfome commission − card fee (store's current %). Also the top products and the
   * 6 months ending in the month of `to`. The store's current active monthly fixed costs are prorated by the days of
   * the period (and of each month, up to `to`) into `fixed_costs` and `profit_after_fixed`.
   */
  async profit(storeId: string, query: { from?: string; to?: string }): Promise<ProfitReportResponse> {
    const period = parsePeriod(query);
    const to = period.to ?? today();
    const from = period.from ?? `${to.slice(0, 7)}-01`;
    if (from > to) throw new Error('from must not be after to');
    if (daysBetween(from, to) > MAX_PERIOD_DAYS) throw new Error(`Period too long (max ${MAX_PERIOD_DAYS} days)`);

    const months = Array.from({ length: MONTHS }, (_, i) => addMonths(to, i - MONTHS + 1));
    const ds = await createDataSource();
    const [periodRows, monthRows, products, fixedMonthly] = await Promise.all([
      findProfitByMonth(ds, storeId, from, to),
      findProfitByMonth(ds, storeId, `${months[0]}-01`, to),
      findProfitByProduct(ds, storeId, from, to, TOP_PRODUCTS),
      findFixedCostsMonthly(ds, storeId),
    ]);
    const summary = summarize(periodRows);
    const fixedCosts = proratedFixedCost(fixedMonthly, from, to);

    return {
      from,
      to,
      summary: { ...summary, fixed_costs: fixedCosts, fixed_costs_monthly: fixedMonthly, profit_after_fixed: round2(summary.profit - fixedCosts) },
      by_product: products.map((r) => {
        const revenue = num(r.revenue);
        const cost = round2(num(r.cost));
        const profit = round2(revenue - cost);
        return { product_id: r.product_id, name: r.name, quantity: num(r.quantity), revenue, cost, profit, margin_percent: percent(profit, revenue), has_cost: r.has_cost };
      }),
      by_month: months.map((month) => {
        const m = summarize(monthRows.filter((r) => r.month === month));
        const start = `${month}-01`;
        const fixed = proratedFixedCost(fixedMonthly, start, monthEnd(start) < to ? monthEnd(start) : to);
        return { month, revenue: m.revenue, cost: m.cost, fees: round2(m.marketplace_fees + m.card_fees), profit: m.profit, fixed_costs: fixed, profit_after_fixed: round2(m.profit - fixed) };
      }),
    };
  }
}

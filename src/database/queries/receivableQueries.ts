import { Sql } from './recipeQueries.js';
import { MAX_INSTALLMENTS } from '../../services/installments.js';
import { CARD_FEE_PERCENT, CARD_GROSS, IS_CARD_SALE, localDate, TODAY } from './salesSql.js';

/**
 * Money the store still has to receive: aiqfome weekly payouts and card machine settlements.
 * Everything is computed in SQL, grouped, and always scoped to one store ($1).
 */

/** Weeks and payment days follow the Brasília calendar (see salesSql.ts). */
const SALE_DAY = localDate('s.sale_date');

/** Sunday that starts the week (Sunday to Saturday) of a sale. */
const WEEK_START = `(${SALE_DAY} - EXTRACT(DOW FROM ${SALE_DAY})::int)`;

/**
 * What one aiqfome order leaves to settle with aiqfome: its net (base − commission, negative when cancelled) minus
 * what the customer paid the store directly (orders not paid online). A NULL paid_online counts as online.
 */
const ORDER_BALANCE = `(COALESCE(si.net_amount, 0) - CASE WHEN si.paid_online = false THEN COALESCE(si.customer_paid, 0) ELSE 0 END)`;

/** aiqfome orders of store $1 grouped by week; `from`/`to` are SQL date expressions that limit the week start. */
const aiqfomeWeeks = (from: string, to: string) => `
  SELECT ${WEEK_START} AS week_start,
         COUNT(*)::int AS orders,
         COUNT(*) FILTER (WHERE s.status = 'cancelled')::int AS cancelled,
         COALESCE(SUM(s.total_amount) FILTER (WHERE s.status <> 'cancelled'), 0) AS gross,
         COALESCE(SUM(si.platform_fee), 0) AS commission,
         COALESCE(SUM(si.customer_paid) FILTER (WHERE si.paid_online = false AND s.status <> 'cancelled'), 0) AS received_direct,
         SUM(${ORDER_BALANCE}) AS expected
    FROM sales s
    JOIN sale_integrations si ON si.sale_id = s.id AND si.origin = 'aiqfome'
   WHERE s.store_id = $1
     AND s.sale_date >= ${from} AND s.sale_date < ${to} + 8
     AND ${WEEK_START} BETWEEN ${from} AND ${to}
   GROUP BY 1`;

export interface AiqfomeWeekRow {
  week_start: string;
  week_end: string;
  payout_date: string;
  orders: number;
  cancelled: number;
  gross: string;
  commission: string;
  received_direct: string;
  expected: string;
  payout_id: string | null;
  paid_on: string | null;
  amount: string | null;
  notes: string | null;
  difference: string | null;
  status: 'open' | 'pending' | 'late' | 'received';
}

/**
 * Weeks with aiqfome orders or a recorded payout, newest first. Without `from`/`to`: the 8 weeks up to the current one.
 * Status: received (payout recorded), open (the week is not over), pending (payout date today or later), late.
 */
export async function findAiqfomeWeeks(db: Sql, storeId: string, from: string | null, to: string | null): Promise<AiqfomeWeekRow[]> {
  return db.query(
    `WITH b AS (
       SELECT COALESCE($3::date, ${TODAY} - EXTRACT(DOW FROM ${TODAY})::int) AS to_d
     ), bounds AS (
       SELECT COALESCE($2::date, to_d - 49) AS from_d, to_d FROM b
     ), weeks AS (${aiqfomeWeeks('(SELECT from_d FROM bounds)', '(SELECT to_d FROM bounds)')}
     ), payouts AS (
       SELECT p.* FROM marketplace_payouts p, bounds
        WHERE p.store_id = $1 AND p.origin = 'aiqfome' AND p.week_start BETWEEN bounds.from_d AND bounds.to_d
     )
     SELECT to_char(x.week_start, 'YYYY-MM-DD') AS week_start,
            to_char(x.week_start + 6, 'YYYY-MM-DD') AS week_end,
            to_char(x.week_start + 10, 'YYYY-MM-DD') AS payout_date,
            COALESCE(w.orders, 0) AS orders, COALESCE(w.cancelled, 0) AS cancelled,
            COALESCE(w.gross, 0) AS gross, COALESCE(w.commission, 0) AS commission,
            COALESCE(w.received_direct, 0) AS received_direct, COALESCE(w.expected, 0) AS expected,
            p.id AS payout_id, to_char(p.paid_on, 'YYYY-MM-DD') AS paid_on, p.amount, p.notes,
            p.amount - COALESCE(w.expected, 0) AS difference,
            CASE WHEN p.id IS NOT NULL THEN 'received'
                 WHEN x.week_start + 6 >= ${TODAY} THEN 'open'
                 WHEN x.week_start + 10 >= ${TODAY} THEN 'pending'
                 ELSE 'late' END AS status
       FROM weeks w
       FULL JOIN payouts p ON p.week_start = w.week_start
       CROSS JOIN LATERAL (SELECT COALESCE(w.week_start, p.week_start) AS week_start) x
      ORDER BY x.week_start DESC`,
    [storeId, from, to]
  );
}

export interface AiqfomeReceivableRow {
  date: string;
  week_start: string;
  count: number;
  expected: string;
  late: boolean;
}

/**
 * aiqfome weeks that are over and have no recorded payout, whose payout date is on or before `to`
 * (overdue ones included, with their own date).
 */
export async function findAiqfomeReceivables(db: Sql, storeId: string, to: string): Promise<AiqfomeReceivableRow[]> {
  return db.query(
    `SELECT to_char(w.week_start + 10, 'YYYY-MM-DD') AS date, to_char(w.week_start, 'YYYY-MM-DD') AS week_start,
            w.orders AS count, w.expected, (w.week_start + 10 < ${TODAY}) AS late
       FROM (${aiqfomeWeeks(`'0001-01-01'::date`, '$2::date - 10')}) w
      WHERE w.week_start + 6 < ${TODAY}
        AND NOT EXISTS (SELECT 1 FROM marketplace_payouts p WHERE p.store_id = $1 AND p.origin = 'aiqfome' AND p.week_start = w.week_start)`,
    [storeId, to]
  );
}

export interface CardReceivableRow {
  date: string;
  source: 'debit_card' | 'credit_card';
  count: number;
  gross: string;
  fee: string;
}

/**
 * Card sales (paid, not cancelled) grouped by the day the card machine pays them and by method, with the store's
 * current settings: day = payment day + D+N, fee = gross × fee %. The gross of an aiqfome order paid outside the app
 * is what the customer paid; aiqfome orders paid online are left out (that money comes in the aiqfome payout).
 * A credit sale in N installments becomes N receivables: installment k lands 30 × (k − 1) days after the first and
 * the gross is split like services/installments.ts `splitAmount` (floor of the cents, leftover in the first). `count`
 * counts installments.
 */
export async function findCardReceivables(db: Sql, storeId: string, from: string, to: string): Promise<CardReceivableRow[]> {
  return db.query(
    `WITH card AS (
       SELECT s.payment_method AS source,
              ${localDate('COALESCE(s.paid_at, s.sale_date)')}
                + CASE WHEN s.payment_method = 'debit_card' THEN st.card_debit_days ELSE st.card_credit_days END
                + 30 * (k - 1) AS date,
              ${CARD_FEE_PERCENT} AS fee_percent,
              FLOOR(ROUND(${CARD_GROSS} * 100) / n) / 100
                + CASE WHEN k = 1 THEN (ROUND(${CARD_GROSS} * 100) - FLOOR(ROUND(${CARD_GROSS} * 100) / n) * n) / 100 ELSE 0 END AS gross
         FROM sales s
         JOIN stores st ON st.id = s.store_id
         LEFT JOIN sale_integrations si ON si.sale_id = s.id
         CROSS JOIN LATERAL (SELECT CASE WHEN s.payment_method = 'credit_card' THEN s.installments ELSE 1 END AS n) i
         CROSS JOIN LATERAL generate_series(1, i.n) k
        WHERE s.store_id = $1 AND ${IS_CARD_SALE}
          AND COALESCE(s.paid_at, s.sale_date) >= $2::date - ${365 + 30 * (MAX_INSTALLMENTS - 1)}
          AND COALESCE(s.paid_at, s.sale_date) < $3::date + 2
     )
     SELECT to_char(date, 'YYYY-MM-DD') AS date, source, COUNT(*)::int AS count, SUM(gross) AS gross,
            ROUND(SUM(gross) * MAX(fee_percent) / 100, 2) AS fee
       FROM card
      WHERE date BETWEEN $2::date AND $3::date
      GROUP BY date, source`,
    [storeId, from, to]
  );
}

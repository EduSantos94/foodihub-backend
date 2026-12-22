/**
 * SQL fragments shared by the money reports (receivables, profit). They expect the sale as `s`, its
 * sale_integrations row as `si` (LEFT JOIN) and its store as `st`.
 */

/** Timestamps are stored in UTC; days follow the Brasília calendar (UTC−3, no daylight saving). */
export const localDate = (ts: string) => `((${ts}) - INTERVAL '3 hours')::date`;
export const TODAY = localDate("NOW() AT TIME ZONE 'UTC'");

/** The sale's Brasília day is between two SQL dates; written on `s.sale_date` itself so its index can be used. */
export const saleDayBetween = (from: string, to: string) =>
  `s.sale_date >= (${from})::date + INTERVAL '3 hours' AND s.sale_date < (${to})::date + INTERVAL '27 hours'`;

/** "Últimos 30 dias" of the dashboard and reports: today and the 29 days before, by the sale's Brasília day. */
export const IN_LAST_30_DAYS = saleDayBetween(`${TODAY} - 29`, TODAY);

/**
 * A sale the card machine settles: paid by card and not cancelled. aiqfome orders paid online are left out
 * (that money comes in the aiqfome payout).
 */
export const IS_CARD_SALE = `s.payment_method IN ('debit_card', 'credit_card') AND s.payment_status = 'paid' AND s.status <> 'cancelled'
  AND (si.origin IS DISTINCT FROM 'aiqfome' OR si.paid_online = false)`;

/** What the card machine charged: what the customer paid for an aiqfome order, the sale total otherwise. */
export const CARD_GROSS = `CASE WHEN si.origin = 'aiqfome' THEN COALESCE(si.customer_paid, 0) ELSE s.total_amount END`;

/** The store's current fee % for the card of the sale. */
export const CARD_FEE_PERCENT = `CASE WHEN s.payment_method = 'debit_card' THEN st.card_debit_fee_percent ELSE st.card_credit_fee_percent END`;

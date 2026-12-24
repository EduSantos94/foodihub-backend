import { Sql } from './recipeQueries.js';
import { TODAY } from './salesSql.js';

/**
 * Payables (contas a pagar): the purchase installments by due date. Always scoped to one store ($1).
 * "Today" is the Brasília day (salesSql.ts).
 */

/** What is owed: installments (`i`) of the purchases (`p`) that were not cancelled. */
const PAYABLES = `purchase_installments i
       JOIN purchases p ON p.id = i.purchase_id AND p.store_id = i.store_id AND p.payment_status IS DISTINCT FROM 'cancelled'`;

export interface PayableRow {
  id: string;
  purchase_id: string;
  purchase_label: string;
  supplier_name: string | null;
  number: number;
  count: number;
  due_date: string;
  amount: string;
  paid_at: string | null;
  status: 'paid' | 'open' | 'overdue';
}

/** Installments due in `month` (YYYY-MM), or, with `overdue`, every open installment due before today. */
export async function findPayables(db: Sql, storeId: string, month: string, overdue: boolean): Promise<PayableRow[]> {
  const filter = overdue
    ? `i.paid_at IS NULL AND i.due_date < ${TODAY}`
    : `i.due_date >= ($2 || '-01')::date AND i.due_date < ($2 || '-01')::date + INTERVAL '1 month'`;
  return db.query(
    `SELECT i.id, i.purchase_id,
            COALESCE(NULLIF(p.purchase_number, ''), '#' || LEFT(p.id::text, 8)) AS purchase_label,
            s.name AS supplier_name, i.number,
            (SELECT COUNT(*) FROM purchase_installments c WHERE c.purchase_id = i.purchase_id)::int AS count,
            to_char(i.due_date, 'YYYY-MM-DD') AS due_date, i.amount, to_char(i.paid_at, 'YYYY-MM-DD') AS paid_at,
            CASE WHEN i.paid_at IS NOT NULL THEN 'paid' WHEN i.due_date < ${TODAY} THEN 'overdue' ELSE 'open' END AS status
       FROM ${PAYABLES}
       LEFT JOIN suppliers s ON s.id = p.supplier_id
      WHERE i.store_id = $1 AND ${filter}
      ORDER BY i.due_date, s.name, i.id`,
    overdue ? [storeId] : [storeId, month]
  );
}

export interface PayableMonthRow {
  month: string;
  total: string;
  open: string;
  paid: string;
  count: number;
}

/** The 12 months from the current one, with the installments due in each. */
export async function findPayableMonths(db: Sql, storeId: string): Promise<PayableMonthRow[]> {
  return db.query(
    `WITH m AS (
       SELECT (date_trunc('month', ${TODAY}) + make_interval(months => g))::date AS start FROM generate_series(0, 11) g
     )
     SELECT to_char(m.start, 'YYYY-MM') AS month, COALESCE(SUM(i.amount), 0) AS total,
            COALESCE(SUM(i.amount) FILTER (WHERE i.paid_at IS NULL), 0) AS open,
            COALESCE(SUM(i.amount) FILTER (WHERE i.paid_at IS NOT NULL), 0) AS paid, COUNT(i.id)::int AS count
       FROM m
       LEFT JOIN (${PAYABLES}) ON i.store_id = $1 AND i.due_date >= m.start AND i.due_date < m.start + INTERVAL '1 month'
      GROUP BY m.start
      ORDER BY m.start`,
    [storeId]
  );
}

/** Open installments due before today: their sum and how many. */
export async function findOverdueTotal(db: Sql, storeId: string): Promise<{ total: string; count: number }> {
  const [row] = await db.query(
    `SELECT COALESCE(SUM(i.amount), 0) AS total, COUNT(*)::int AS count
       FROM ${PAYABLES}
      WHERE i.store_id = $1 AND i.paid_at IS NULL AND i.due_date < ${TODAY}`,
    [storeId]
  );
  return row;
}

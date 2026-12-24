import { createDataSource } from '../database/connection.js';
import { findOverdueTotal, findPayableMonths, findPayables } from '../database/queries/payableQueries.js';
import { today } from './period.js';
import { PayablesResponse } from '../types/index.js';

/** Payables (contas a pagar): purchase installments by month. Admin/manager only (see the routes). */
export class PayableService {
  /** `month` (YYYY-MM, default the current one) or, with `overdue`, every overdue installment. */
  async listPayables(storeId: string, query: { month?: string; overdue?: string }): Promise<PayablesResponse> {
    const month = query.month ?? today().slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('month must be YYYY-MM');
    const overdue = query.overdue === 'true';
    const ds = await createDataSource();
    const [items, months, late] = await Promise.all([
      findPayables(ds, storeId, month, overdue),
      findPayableMonths(ds, storeId),
      findOverdueTotal(ds, storeId),
    ]);
    return {
      month,
      overdue,
      summary: {
        overdue: { total: Number(late.total), count: Number(late.count) },
        months: months.map((m) => ({ month: m.month, total: Number(m.total), open: Number(m.open), paid: Number(m.paid), count: Number(m.count) })),
      },
      items: items.map((i) => ({ ...i, number: Number(i.number), count: Number(i.count), amount: Number(i.amount) })),
    };
  }
}

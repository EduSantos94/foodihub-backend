import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { RUN, createTestStore, TestStore } from './helpers.js';
import { ReportService } from '../services/ReportService.js';

describe.skipIf(!RUN)('overview: "últimos 30 dias" by the Brasília sale day (real database)', () => {
  let t: TestStore;

  /** A sale `daysAgo` Brasília days ago at 12:00 local time; created_at is always now, like a history import. */
  const sale = (daysAgo: number, total: number, status = 'delivered') =>
    t.ds.query(
      `INSERT INTO sales(store_id, sale_date, subtotal, total_amount, status, payment_method, payment_status)
       VALUES ($1, ((NOW() AT TIME ZONE 'UTC') - INTERVAL '3 hours')::date - $2::int + INTERVAL '15 hours', $3, $3, $4, 'cash', 'paid')`,
      [t.storeId, daysAgo, total, status]
    );

  beforeAll(async () => {
    t = await createTestStore('overview');
    await sale(0, 10); // today
    await sale(29, 20); // first day of the window
    await sale(30, 400); // one day before the window, entered today
    await sale(3, 800, 'cancelled');
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  it('counts sales by their day, not by when they were entered, and leaves cancelled ones out', async () => {
    const o = await new ReportService().overview(t.storeId);
    expect(o.summary).toMatchObject({ total_sales: 2, total_revenue: 30, cancelled_sales: 1 });
    expect(o.daily.map((d) => d.revenue)).toEqual([20, 10]);
  });
});

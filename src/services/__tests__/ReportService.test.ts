import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ReportService } from '../ReportService.js';
import { createDataSource } from '../../database/connection.js';

vi.mock('../../database/connection.js', () => ({ createDataSource: vi.fn() }));

describe('ReportService', () => {
  let query: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    query = vi.fn(async (sql: string) => {
      if (sql.includes('vw_sales_by_status'))
        return [
          { status: 'delivered', total_sales: '4', total_revenue: '200.50', avg_value: '50.125' },
          { status: 'pending', total_sales: '1', total_revenue: '49.50', avg_value: '49.50' },
          { status: 'cancelled', total_sales: '2', total_revenue: '90', avg_value: '45' },
        ];
      return [];
    });
    (createDataSource as any).mockResolvedValue({ query });
  });

  it('excludes cancelled sales from the summary and converts numerics', async () => {
    const result = await new ReportService().overview('store-1');
    expect(result.summary).toEqual({ total_sales: 5, total_revenue: 250, avg_ticket: 50, cancelled_sales: 2 });
    expect(result.sales_by_status[0]).toEqual({ status: 'delivered', total_sales: 4, total_revenue: 200.5, avg_value: 50.125 });
  });

  it('filters every query by the store', async () => {
    await new ReportService().overview('store-1');
    expect(query).toHaveBeenCalled();
    for (const [sql, params] of query.mock.calls) {
      expect(sql).toContain('store_id = $1');
      expect(params).toEqual(['store-1']);
    }
  });

  it('has no division by zero when there are no sales', async () => {
    query.mockResolvedValue([]);
    const result = await new ReportService().overview('store-1');
    expect(result.summary.avg_ticket).toBe(0);
  });

  describe('profit', () => {
    const month = (m: string, v: Partial<Record<string, string | number>>) => ({
      month: m, sales: 0, revenue: '0', cost: '0', revenue_with_cost: '0', marketplace_fees: '0', card_fees: '0', ...v,
    });

    it('computes the summary, pads the 6 months ending in the month of to', async () => {
      const dec = month('2026-12', { sales: 3, revenue: '200.00', cost: '45.5000', revenue_with_cost: '150.00', marketplace_fees: '12.30', card_fees: '2.4567' });
      const sep = month('2026-09', { sales: 1, revenue: '50.00', cost: '10', revenue_with_cost: '50.00' });
      query.mockImplementation(async (sql: string, params: unknown[]) => {
        if (sql.includes('sale_items i ON i.sale_id = s.id')) return [{ product_id: 'p1', name: 'Bolo de pote', quantity: 4, revenue: '60.00', cost: '18.4000', has_cost: true }];
        if (sql.includes('FROM fixed_costs')) return [{ total: '3100.00' }];
        return params[1] === '2026-12-01' ? [dec] : [sep, dec];
      });

      const r = await new ReportService().profit('store-1', { from: '01/12/2026', to: '2026-12-21' });
      expect(r.from).toBe('2026-12-01');
      expect(r.to).toBe('2026-12-21');
      expect(r.summary).toEqual({
        sales: 3, revenue: 200, cost: 45.5, revenue_with_cost: 150, revenue_without_cost: 50,
        marketplace_fees: 12.3, card_fees: 2.46, profit: 139.74, margin_percent: 69.87, products_margin_percent: 69.67,
        // 21 of the 31 days of December
        fixed_costs: 2100, fixed_costs_monthly: 3100, profit_after_fixed: -1960.26,
      });
      expect(r.by_product).toEqual([{ product_id: 'p1', name: 'Bolo de pote', quantity: 4, revenue: 60, cost: 18.4, profit: 41.6, margin_percent: 69.33, has_cost: true }]);
      expect(r.by_month.map((m) => m.month)).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
      expect(r.by_month[0]).toEqual({ month: '2026-07', revenue: 0, cost: 0, fees: 0, profit: 0, fixed_costs: 3100, profit_after_fixed: -3100 });
      expect(r.by_month[2]).toEqual({ month: '2026-09', revenue: 50, cost: 10, fees: 0, profit: 40, fixed_costs: 3100, profit_after_fixed: -3060 });
      // the month of `to` only counts up to `to`
      expect(r.by_month[5]).toEqual({ month: '2026-12', revenue: 200, cost: 45.5, fees: 14.76, profit: 139.74, fixed_costs: 2100, profit_after_fixed: -1960.26 });
      // The window of the months starts on the first day of the oldest one
      expect(query.mock.calls.map(([, params]) => params.slice(0, 3))).toContainEqual(['store-1', '2026-07-01', '2026-12-21']);
      for (const [sql, params] of query.mock.calls) {
        expect(sql).toMatch(/\bstore_id = \$1/);
        expect(params[0]).toBe('store-1');
      }
    });

    it('without fixed costs, profit after fixed is the profit', async () => {
      query.mockImplementation(async (sql: string) => (sql.includes('FROM fixed_costs') ? [{ total: '0' }] : [month('2026-12', { revenue: '100.00' })]));
      const r = await new ReportService().profit('store-1', { from: '2026-12-01', to: '2026-12-31' });
      expect(r.summary).toMatchObject({ profit: 100, fixed_costs: 0, fixed_costs_monthly: 0, profit_after_fixed: 100 });
    });

    it('has null margins and no negative revenue without cost when there is no revenue', async () => {
      query.mockResolvedValue([month('2026-12', { marketplace_fees: '5.53' })]);
      const r = await new ReportService().profit('store-1', { from: '2026-12-01', to: '2026-12-31' });
      expect(r.summary).toMatchObject({ revenue: 0, revenue_without_cost: 0, profit: -5.53, margin_percent: null, products_margin_percent: null });
    });

    it('crosses the year when counting back the months', async () => {
      const r = await new ReportService().profit('store-1', { from: '2027-02-01', to: '2027-02-10' });
      expect(r.by_month.map((m) => m.month)).toEqual(['2026-09', '2026-10', '2026-11', '2026-12', '2027-01', '2027-02']);
    });

    it('defaults to the first day of the month of to, and to today in Brasília', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2027-01-01T02:30:00Z')); // still 31/12/2026 in Brasília
      try {
        const r = await new ReportService().profit('store-1', {});
        expect([r.from, r.to]).toEqual(['2026-12-01', '2026-12-31']);
        expect((await new ReportService().profit('store-1', { to: '15/11/2026' })).from).toBe('2026-11-01');
      } finally {
        vi.useRealTimers();
      }
    });

    it.each([
      [{ from: 'ontem' }, 'from and to must be dates (DD/MM/AAAA or YYYY-MM-DD)'],
      [{ to: '31/02/2026' }, 'from and to must be dates'],
      [{ from: '2026-12-10', to: '2026-12-09' }, 'from must not be after to'],
      [{ from: '2026-12-01', to: '2026-11-30' }, 'from must not be after to'],
      [{ from: '2025-01-01', to: '2026-01-02' }, 'Period too long (max 366 days)'],
    ])('rejects %j', async (q, message) => {
      await expect(new ReportService().profit('store-1', q)).rejects.toThrow(message);
      expect(query).not.toHaveBeenCalled();
    });

    it('accepts a period of exactly 366 days', async () => {
      await expect(new ReportService().profit('store-1', { from: '2024-01-01', to: '2024-12-31' })).resolves.toBeTruthy();
    });
  });
});

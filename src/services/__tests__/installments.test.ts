import { describe, it, expect } from 'vitest';
import { addMonthsKeepingDay, installmentCount, paymentFromInstallments, planInstallments, splitAmount } from '../installments.js';

describe('installments', () => {
  it('splits the cents evenly with the leftover in the first part', () => {
    expect(splitAmount(100, 3)).toEqual([33.34, 33.33, 33.33]);
    expect(splitAmount(1200, 12)).toEqual(Array(12).fill(100));
    expect(splitAmount(0.05, 3)).toEqual([0.03, 0.01, 0.01]);
    expect(splitAmount(0, 2)).toEqual([0, 0]);
    expect(splitAmount(10.1, 1)).toEqual([10.1]);
    const parts = splitAmount(999.99, 7);
    expect(Math.round(parts.reduce((s, p) => s + p, 0) * 100)).toBe(99999);
  });

  it('keeps the day, moving it to the month end when it does not exist', () => {
    expect([0, 1, 2, 3].map((k) => addMonthsKeepingDay('2027-01-31', k))).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
    expect(addMonthsKeepingDay('2028-01-30', 1)).toBe('2028-02-29');
    expect(addMonthsKeepingDay('2026-11-10', 2)).toBe('2027-01-10');
  });

  it('plans monthly installments', () => {
    expect(planInstallments(100, 3, '2027-01-10')).toEqual([
      { number: 1, due_date: '2027-01-10', amount: 33.34 },
      { number: 2, due_date: '2027-02-10', amount: 33.33 },
      { number: 3, due_date: '2027-03-10', amount: 33.33 },
    ]);
  });

  it('accepts whole numbers from 1 to 24', () => {
    expect(installmentCount(24, 'n')).toBe(24);
    for (const bad of [0, 25, 1.5, '2', null]) expect(() => installmentCount(bad, 'n')).toThrow('n must be a whole number from 1 to 24');
  });

  it('derives the purchase payment from its installments', () => {
    const i = (amount: string, paid_at: string | null) => ({ amount, paid_at });
    expect(paymentFromInstallments([i('10.00', null), i('10.00', null)])).toEqual({ payment_status: 'pending', paid_amount: 0, payment_date: null });
    expect(paymentFromInstallments([i('10.10', '2027-01-05'), i('10.00', null)])).toEqual({ payment_status: 'partial', paid_amount: 10.1, payment_date: null });
    expect(paymentFromInstallments([i('10.10', '2027-02-05'), i('10.20', '2027-01-05')])).toEqual({ payment_status: 'paid', paid_amount: 20.3, payment_date: '2027-02-05' });
  });
});

import { describe, it, expect } from 'vitest';
import { monthEnd, proratedFixedCost } from '../period.js';

describe('proratedFixedCost', () => {
  it('a whole month is the monthly total', () => {
    expect(proratedFixedCost(3000, '2026-11-01', '2026-11-30')).toBe(3000);
  });

  it('15 of 30 days is half', () => {
    expect(proratedFixedCost(3000, '2026-11-01', '2026-11-15')).toBe(1500);
  });

  it('adds the part of each month of a period over two months', () => {
    // 16 of 30 days of November + 10 of 31 of December
    expect(proratedFixedCost(3100, '2026-11-15', '2026-12-10')).toBe(round2(3100 * 16 / 30 + 1000));
  });

  it('uses the days of February (28 or 29)', () => {
    expect(proratedFixedCost(2800, '2027-02-01', '2027-02-14')).toBe(1400);
    expect(proratedFixedCost(2900, '2028-02-01', '2028-02-29')).toBe(2900);
    expect(proratedFixedCost(2900, '2028-02-29', '2028-02-29')).toBe(100);
  });

  it('a single day, a year and zero', () => {
    expect(proratedFixedCost(3100, '2026-12-25', '2026-12-25')).toBe(100);
    expect(proratedFixedCost(1000, '2026-01-01', '2026-12-31')).toBe(12000);
    expect(proratedFixedCost(0, '2026-01-01', '2026-03-31')).toBe(0);
  });

  it('monthEnd', () => {
    expect([monthEnd('2026-12-05'), monthEnd('2027-02-10'), monthEnd('2028-02-01')]).toEqual(['2026-12-31', '2027-02-28', '2028-02-29']);
  });
});

const round2 = (n: number) => Math.round(n * 100) / 100;

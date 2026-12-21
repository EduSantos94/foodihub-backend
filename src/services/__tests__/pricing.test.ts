import { describe, it, expect } from 'vitest';
import { assertPriceMode, quantityByProduct, unitPriceFor, validateTiers } from '../pricing.js';

describe('pricing', () => {
  const tiers = [{ min_quantity: 10, unit_price: 9 }, { min_quantity: 50, unit_price: 8 }];

  describe('unitPriceFor', () => {
    it('fixed (or no mode): the product price, ignoring a sent price and tiers', () => {
      expect(unitPriceFor({ name: 'Bolo', price: '12.50', price_mode: 'fixed' }, tiers, 100, 1)).toBe(12.5);
      expect(unitPriceFor({ name: 'Bolo', price: 12.5 }, [], 1)).toBe(12.5);
    });

    it('tiered: the tier with the highest min_quantity reached, else the product price', () => {
      const p = { name: 'Cookie', price: '10.00', price_mode: 'tiered' as const };
      expect(unitPriceFor(p, tiers, 1)).toBe(10);
      expect(unitPriceFor(p, tiers, 9)).toBe(10);
      expect(unitPriceFor(p, tiers, 10)).toBe(9);
      expect(unitPriceFor(p, tiers, 49)).toBe(9);
      expect(unitPriceFor(p, [...tiers].reverse(), 50)).toBe(8);
      expect(unitPriceFor(p, [], 100)).toBe(10);
      expect(unitPriceFor(p, tiers, 10, 1)).toBe(9); // a sent price is ignored
      expect(unitPriceFor(p, [{ min_quantity: 2, unit_price: 0 }], 2)).toBe(0);
    });

    it('open: the sent price, required, > 0 and with at most 2 decimals', () => {
      const p = { name: 'Mini cookies', price: 0, price_mode: 'open' as const };
      expect(unitPriceFor(p, tiers, 100, 7.5)).toBe(7.5);
      expect(unitPriceFor(p, [], 1, 0.29)).toBe(0.29);
      expect(() => unitPriceFor(p, [], 1)).toThrow('Price is required for "Mini cookies"');
      expect(() => unitPriceFor(p, [], 1, null)).toThrow('Price is required');
      for (const bad of [0, -1, 1.234, '7.50', NaN, Infinity, 1e8]) {
        expect(() => unitPriceFor(p, [], 1, bad)).toThrow('unit_price must be a number greater than 0');
      }
    });
  });

  it('quantityByProduct sums every line of a product', () => {
    expect(quantityByProduct([{ product_id: 'a', quantity: 6 }, { product_id: 'b', quantity: 1 }, { product_id: 'a', quantity: 4 }]))
      .toEqual(new Map([['a', 10], ['b', 1]]));
  });

  describe('validateTiers', () => {
    it('returns them sorted by min_quantity', () => {
      expect(validateTiers([{ min_quantity: 50, unit_price: 8 }, { min_quantity: 10, unit_price: 9 }])).toEqual(tiers);
      expect(validateTiers([])).toEqual([]);
    });

    it('rejects bad lists and values', () => {
      expect(() => validateTiers(undefined)).toThrow('tiers must be a list');
      expect(() => validateTiers(Array.from({ length: 11 }, (_, i) => ({ min_quantity: i + 2, unit_price: 1 })))).toThrow('At most 10 tiers');
      for (const q of [1, 0, 2.5, '10', null]) {
        expect(() => validateTiers([{ min_quantity: q, unit_price: 1 }])).toThrow('min_quantity must be a whole number of at least 2');
      }
      for (const v of [-1, 1.001, '9', undefined]) {
        expect(() => validateTiers([{ min_quantity: 10, unit_price: v }])).toThrow('unit_price must be a number of at least 0');
      }
      expect(() => validateTiers([null])).toThrow('min_quantity');
      expect(() => validateTiers([{ min_quantity: 10, unit_price: 9 }, { min_quantity: 10, unit_price: 8 }])).toThrow('Repeated min_quantity');
    });
  });

  it('assertPriceMode accepts the three modes (or nothing)', () => {
    for (const m of ['fixed', 'open', 'tiered', undefined]) expect(() => assertPriceMode(m)).not.toThrow();
    expect(() => assertPriceMode('free')).toThrow('price_mode must be fixed, open or tiered');
  });
});

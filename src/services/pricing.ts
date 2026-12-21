/**
 * Product price modes (pure rules, no database). The price of a sale item comes from the product, except in the
 * 'open' mode ("preço combinado"), where the price agreed at the sale is sent with the item.
 */
import { PriceMode, PriceTier } from '../types/index.js';

export const PRICE_MODES: readonly PriceMode[] = ['fixed', 'open', 'tiered'];
export const MAX_PRICE_TIERS = 10;
/** sale_items.unit_price is DECIMAL(10,2) */
const MAX_PRICE = 1e8;

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** A money value with at most 2 decimals, from `min` (inclusive) up to the column limit. */
const isMoney = (v: unknown, min: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v < MAX_PRICE && round2(v) === v;

export function assertPriceMode(mode: unknown): void {
  if (mode !== undefined && !PRICE_MODES.includes(mode as PriceMode)) throw new Error('price_mode must be fixed, open or tiered');
}

/** Validates the tiers of a product and returns them sorted by min_quantity. */
export function validateTiers(tiers: unknown): PriceTier[] {
  if (!Array.isArray(tiers)) throw new Error('tiers must be a list');
  if (tiers.length > MAX_PRICE_TIERS) throw new Error(`At most ${MAX_PRICE_TIERS} tiers`);
  const out = tiers.map((t) => {
    if (!t || !Number.isInteger(t.min_quantity) || t.min_quantity < 2 || t.min_quantity > 1_000_000) {
      throw new Error('min_quantity must be a whole number of at least 2');
    }
    if (!isMoney(t.unit_price, 0)) throw new Error('unit_price must be a number of at least 0');
    return { min_quantity: t.min_quantity as number, unit_price: t.unit_price as number };
  });
  if (new Set(out.map((t) => t.min_quantity)).size !== out.length) throw new Error('Repeated min_quantity');
  return out.sort((a, b) => a.min_quantity - b.min_quantity);
}

/** Quantity of each product over all the lines of a sale (every size included): the tiers look at this total. */
export function quantityByProduct(lines: { product_id: string; quantity: number }[]): Map<string, number> {
  const total = new Map<string, number>();
  for (const l of lines) total.set(l.product_id, (total.get(l.product_id) ?? 0) + l.quantity);
  return total;
}

/**
 * Unit price of a product in a sale.
 * - fixed: products.price;
 * - open: the price sent with the item (required, > 0, 2 decimals);
 * - tiered: the tier with the highest min_quantity <= totalQty, else products.price.
 * `sentPrice` is ignored unless the mode is 'open'.
 */
export function unitPriceFor(
  product: { name: string; price: number | string; price_mode?: PriceMode },
  tiers: PriceTier[],
  totalQty: number,
  sentPrice?: unknown
): number {
  if (product.price_mode === 'open') {
    if (sentPrice === undefined || sentPrice === null) throw new Error(`Price is required for "${product.name}"`);
    if (!isMoney(sentPrice, 0) || sentPrice === 0) throw new Error('unit_price must be a number greater than 0');
    return sentPrice;
  }
  let price = Number(product.price);
  if (product.price_mode === 'tiered') {
    let reached = 0;
    for (const t of tiers) {
      if (t.min_quantity <= totalQty && t.min_quantity > reached) [reached, price] = [t.min_quantity, Number(t.unit_price)];
    }
  }
  return price;
}

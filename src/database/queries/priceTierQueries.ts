/** Wholesale price tiers of products (product_price_tiers). The table has no store_id: the store is the product's. */
import { PriceTier } from '../../types/index.js';
import { Sql } from './recipeQueries.js';

/** Tiers of each given product of the store, sorted by min_quantity. Products without tiers are not in the map. */
export async function findPriceTiers(db: Sql, storeId: string, productIds: string[]): Promise<Map<string, PriceTier[]>> {
  const tiers = new Map<string, PriceTier[]>();
  if (productIds.length === 0) return tiers;
  const rows = await db.query(
    `SELECT t.product_id, t.min_quantity, t.unit_price
       FROM product_price_tiers t
       JOIN products p ON p.id = t.product_id
      WHERE p.store_id = $1 AND t.product_id = ANY($2::uuid[])
      ORDER BY t.product_id, t.min_quantity`,
    [storeId, productIds]
  );
  for (const r of rows) {
    const list = tiers.get(r.product_id) ?? [];
    list.push({ min_quantity: Number(r.min_quantity), unit_price: Number(r.unit_price) });
    tiers.set(r.product_id, list);
  }
  return tiers;
}

/** Replaces the tiers of a product (an empty list removes them). Check the product's store first; run it in a transaction. */
export async function replacePriceTiers(db: Sql, productId: string, tiers: PriceTier[]): Promise<void> {
  await db.query('DELETE FROM product_price_tiers WHERE product_id = $1', [productId]);
  if (tiers.length === 0) return;
  await db.query(
    `INSERT INTO product_price_tiers (product_id, min_quantity, unit_price)
     SELECT $1, x.min_quantity, x.unit_price FROM UNNEST($2::int[], $3::numeric[]) AS x(min_quantity, unit_price)`,
    [productId, tiers.map((t) => t.min_quantity), tiers.map((t) => t.unit_price)]
  );
}

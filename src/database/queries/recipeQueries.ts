/**
 * Cost of supplies and products (the "ficha técnica"). A supply costs the unit price of its last purchase
 * (latest purchase date, then the latest one entered); a product costs the sum of quantity x that price over its recipe.
 */

/** Anything that runs SQL: a DataSource, an EntityManager or a transaction manager. */
export interface Sql {
  query(sql: string, params?: unknown[]): Promise<any[]>;
}

const LAST_COST = `
  SELECT DISTINCT ON (pi.supply_id) pi.supply_id, pi.unit_price
    FROM purchase_items pi
    JOIN purchases pu ON pu.id = pi.purchase_id
   WHERE pu.store_id = $1
   ORDER BY pi.supply_id, pu.purchase_date DESC, pu.created_at DESC`;

export const round4 = (n: number) => Math.round(n * 10000) / 10000;
const numberOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export interface RecipeLine {
  supply_id: string;
  supply_name: string;
  unit_measure: string;
  active: boolean;
  quantity: number;
  /** Unit price of the last purchase; null when the supply was never purchased */
  unit_cost: number | null;
}

/** The recipe of one product, by supply name. */
export async function findRecipe(db: Sql, storeId: string, productId: string): Promise<RecipeLine[]> {
  const rows = await db.query(
    `WITH last_cost AS (${LAST_COST})
     SELECT ps.supply_id, s.name AS supply_name, s.unit_measure, s.active, ps.quantity, lc.unit_price AS unit_cost
       FROM product_supplies ps
       JOIN supplies s ON s.id = ps.supply_id
       LEFT JOIN last_cost lc ON lc.supply_id = ps.supply_id
      WHERE ps.store_id = $1 AND ps.product_id = $2
      ORDER BY s.name, ps.supply_id`,
    [storeId, productId]
  );
  return rows.map((r) => ({ ...r, quantity: Number(r.quantity), unit_cost: numberOrNull(r.unit_cost) }));
}

/**
 * Cost of one unit of each given product that has a recipe. The value is null when a supply of the recipe was never
 * purchased (an incomplete cost would look like profit). Products without a recipe are not in the map.
 */
export async function findProductCosts(db: Sql, storeId: string, productIds: string[]): Promise<Map<string, number | null>> {
  if (productIds.length === 0) return new Map();
  const rows = await db.query(
    `WITH last_cost AS (${LAST_COST})
     SELECT ps.product_id, SUM(ps.quantity * lc.unit_price) AS cost, BOOL_AND(lc.unit_price IS NOT NULL) AS complete
       FROM product_supplies ps
       LEFT JOIN last_cost lc ON lc.supply_id = ps.supply_id
      WHERE ps.store_id = $1 AND ps.product_id = ANY($2::uuid[])
      GROUP BY ps.product_id`,
    [storeId, productIds]
  );
  return new Map(rows.map((r) => [r.product_id as string, r.complete ? round4(Number(r.cost)) : null]));
}

/** Unit price of the last purchase of each given supply; supplies never purchased are not in the map. */
export async function findSupplyCosts(db: Sql, storeId: string, supplyIds: string[]): Promise<Map<string, number>> {
  if (supplyIds.length === 0) return new Map();
  const rows = await db.query(`SELECT * FROM (${LAST_COST}) lc WHERE lc.supply_id = ANY($2::uuid[])`, [storeId, supplyIds]);
  return new Map(rows.map((r) => [r.supply_id as string, Number(r.unit_price)]));
}

/** Replaces the recipe of a product (an empty list removes it). Run it inside a transaction. */
export async function replaceRecipe(db: Sql, storeId: string, productId: string, lines: { supply_id: string; quantity: number }[]): Promise<void> {
  await db.query('DELETE FROM product_supplies WHERE store_id = $1 AND product_id = $2', [storeId, productId]);
  if (lines.length === 0) return;
  await db.query(
    `INSERT INTO product_supplies (store_id, product_id, supply_id, quantity)
     SELECT $1, $2, x.supply_id, x.quantity
       FROM UNNEST($3::uuid[], $4::numeric[]) AS x(supply_id, quantity)`,
    [storeId, productId, lines.map((l) => l.supply_id), lines.map((l) => l.quantity)]
  );
}

/** Cost of one item in a size: the product cost times the size's recipe factor (null stays null). */
export const sizedCost = (cost: number | null | undefined, factor: number | string = 1) => (cost == null ? null : round4(cost * Number(factor)));

/**
 * Takes the used quantities out of the supplies' stock, down to 0 at most (a production is never refused).
 * Locks the rows first so `before` is the stock the update started from. Run it inside a transaction.
 */
export async function consumeSupplies(db: Sql, storeId: string, used: { supply_id: string; used: number }[]): Promise<Map<string, { before: number; amount: number }>> {
  if (used.length === 0) return new Map();
  const result = await db.query(
    `WITH old AS (
       SELECT id, amount FROM supplies WHERE store_id = $1 AND id = ANY($2::uuid[]) ORDER BY id FOR UPDATE
     )
     UPDATE supplies s SET amount = GREATEST(s.amount - x.used, 0), updated_at = NOW()
       FROM UNNEST($2::uuid[], $3::numeric[]) AS x(id, used)
       JOIN old ON old.id = x.id
      WHERE s.id = x.id AND s.store_id = $1
     RETURNING s.id, old.amount AS before, s.amount`,
    [storeId, used.map((u) => u.supply_id), used.map((u) => u.used)]
  );
  // TypeORM returns [rows, rowCount] for UPDATE ... RETURNING on postgres
  const rows: any[] = Array.isArray(result[0]) ? result[0] : result;
  return new Map(rows.map((r) => [r.id as string, { before: Number(r.before), amount: Number(r.amount) }]));
}

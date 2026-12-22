import { Repository } from 'typeorm';
import { CategoryModel } from '../database/models/CategoryModel.js';
import { bulkInsert } from '../database/queries/bulkInsert.js';
import { ImportResult, normalizeText, runImport } from './importCommon.js';
import { prepareProductRow, ProductImportRow } from './productImport.js';
import { createDataSource } from '../database/connection.js';
import { pick } from '../utils/pick.js';
import { ProductModel } from '../database/models/ProductModel.js';
import { ProductSizeModel } from '../database/models/ProductSizeModel.js';
import { ProductQueries } from '../database/queries/ProductQueries.js';
import { consumeSupplies, findProductCosts, findRecipe, replaceRecipe, round4, sizedCost } from '../database/queries/recipeQueries.js';
import { findPriceTiers, replacePriceTiers } from '../database/queries/priceTierQueries.js';
import { isUuid } from '../utils/uuid.js';
import { assertPriceMode, validateTiers } from './pricing.js';
import {
  CreateProductRequest,
  UpdateProductRequest,
  ProductResponse,
  ProductSizeResponse,
  CreateProductSizeRequest,
  UpdateProductSizeRequest,
  RecipeResponse,
  SetRecipeRequest,
  ProductionRequest,
  ProductionResponse,
  PriceTier,
  SetPriceTiersRequest,
  PaginatedResponse,
  PaginationQuery,
} from '../types/index.js';

const MAX_RECIPE_ITEMS = 100;
const MAX_PRODUCTION = 100000;

/** A size's recipe factor: a number > 0, at most 100, with up to 3 decimals. */
function recipeFactor(value: unknown): number {
  const v = value as number;
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || v > 100 || Math.abs(Math.round(v * 1000) - v * 1000) > 1e-6) {
    throw new Error('recipe_factor must be a number greater than 0 and at most 100');
  }
  return v;
}

export class ProductService {
  private queries?: ProductQueries;

  private async ensureQueries(): Promise<ProductQueries> {
    if (!this.queries) {
      const ds = await createDataSource();
      const productRepo: Repository<ProductModel> = ds.getRepository(ProductModel);
      const sizeRepo: Repository<ProductSizeModel> = ds.getRepository(ProductSizeModel);
      this.queries = new ProductQueries(productRepo, sizeRepo);
    }
    return this.queries;
  }

  // ==================== Products ====================

  async createProduct(
    storeId: string,
    data: CreateProductRequest
  ): Promise<ProductResponse> {
    assertPriceMode(data.price_mode);
    const q = await this.ensureQueries();
    if (data.category_id) await this.assertCategoryAvailable(q, data.category_id);

    const product = await q.createProduct({
      store_id: storeId,
      name: data.name,
      description: data.description,
      price: data.price,
      amount: data.amount ?? 0,
      category_id: data.category_id,
      price_mode: data.price_mode ?? 'fixed',
      active: true,
    });
    return this.mapProduct(product);
  }

  async getProduct(id: string, storeId: string): Promise<ProductResponse> {
    const q = await this.ensureQueries();
    const product = await q.findProductById(id, storeId);
    if (!product) throw new Error('Product not found');
    return (await this.withDetails(storeId, [product]))[0];
  }

  async listProducts(
    storeId: string,
    query: PaginationQuery
  ): Promise<PaginatedResponse<ProductResponse>> {
    const q = await this.ensureQueries();
    const page = query.page || 1;
    const limit = query.limit || 10;
    const skip = (page - 1) * limit;

    const [products, total] = await q.findAllByStore(storeId, false, skip, limit, query.search);

    return {
      data: await this.withDetails(storeId, products),
      pagination: { page, limit, total, total_pages: Math.ceil(total / limit) },
    };
  }

  async updateProduct(
    id: string,
    storeId: string,
    data: UpdateProductRequest
  ): Promise<ProductResponse> {
    assertPriceMode(data.price_mode);
    const q = await this.ensureQueries();
    const existing = await q.findProductById(id, storeId);
    if (!existing) throw new Error('Product not found');

    // Only the documented fields are accepted (never store_id, deleted_at, ...)
    const changes: Partial<ProductModel> = { updated_at: new Date() };
    if (data.name !== undefined) changes.name = data.name;
    if (data.description !== undefined) changes.description = data.description;
    if (data.price !== undefined) changes.price = data.price;
    if (data.amount !== undefined) changes.amount = data.amount;
    if (data.active !== undefined) changes.active = data.active;
    if (data.price_mode !== undefined) changes.price_mode = data.price_mode;
    if (data.category_id !== undefined) {
      // Moving to another category must pick an existing active one; the current one can stay
      if (data.category_id && data.category_id !== existing.category_id) {
        await this.assertCategoryAvailable(q, data.category_id);
      }
      changes.category_id = data.category_id;
    }

    const updated = await q.updateProduct(id, storeId, changes);
    return (await this.withDetails(storeId, [updated!]))[0];
  }

  /** Stores only select categories that the platform already created and kept active. */
  private async assertCategoryAvailable(q: ProductQueries, categoryId: string): Promise<void> {
    const category = await q.findCategoryById(categoryId);
    if (!category) throw new Error('Category not found');
    if (!category.active) throw new Error('Category is inactive');
  }

  async deleteProduct(id: string, storeId: string): Promise<void> {
    const q = await this.ensureQueries();
    const existing = await q.findProductById(id, storeId);
    if (!existing) throw new Error('Product not found');
    await q.softDeleteProduct(id, storeId);
  }

  /** Maps products with their recipe cost and price tiers (one query each for the whole page). */
  private async withDetails(storeId: string, products: ProductModel[]): Promise<ProductResponse[]> {
    const ds = await createDataSource();
    const ids = products.map((p) => p.id);
    const [costs, tiers] = await Promise.all([findProductCosts(ds, storeId, ids), findPriceTiers(ds, storeId, ids)]);
    return products.map((p) => ({
      ...this.mapProduct(p),
      has_recipe: costs.has(p.id),
      cost: costs.get(p.id) ?? null,
      price_tiers: tiers.get(p.id) ?? [],
    }));
  }

  // ==================== Price tiers ("atacado") ====================

  async getPriceTiers(productId: string, storeId: string): Promise<PriceTier[]> {
    const q = await this.ensureQueries();
    if (!(await q.findProductById(productId, storeId))) throw new Error('Product not found');
    return (await findPriceTiers(await createDataSource(), storeId, [productId])).get(productId) ?? [];
  }

  /** Replaces the tiers (an empty list removes them). Allowed in any price mode; only 'tiered' uses them. */
  async setPriceTiers(productId: string, storeId: string, data: SetPriceTiersRequest): Promise<PriceTier[]> {
    const tiers = validateTiers(data?.tiers);
    const q = await this.ensureQueries();
    if (!(await q.findProductById(productId, storeId))) throw new Error('Product not found');
    await (await createDataSource()).transaction((m) => replacePriceTiers(m, productId, tiers));
    return tiers;
  }

  // ==================== Recipe ("ficha técnica") ====================

  async getRecipe(productId: string, storeId: string): Promise<RecipeResponse> {
    const q = await this.ensureQueries();
    const product = await q.findProductById(productId, storeId);
    if (!product) throw new Error('Product not found');

    const lines = await findRecipe(await createDataSource(), storeId, productId);
    const items = lines.map((l) => ({ ...l, total_cost: l.unit_cost === null ? null : round4(l.quantity * l.unit_cost) }));
    const complete = items.length > 0 && items.every((i) => i.total_cost !== null);
    const cost = complete ? round4(items.reduce((sum, i) => sum + i.total_cost!, 0)) : null;
    const sizes = ((product.sizes ?? []) as ProductSizeModel[]).filter((s) => s.active);
    return {
      items,
      cost,
      markup_percent: this.markup(product),
      size_costs: sizes
        .map((s) => ({ size_id: s.id, name: s.name, recipe_factor: Number(s.recipe_factor ?? 1), cost: sizedCost(cost, s.recipe_factor ?? 1) }))
        .sort((a, b) => a.recipe_factor - b.recipe_factor || a.name.localeCompare(b.name)),
    };
  }

  // ==================== Production ====================

  /**
   * "Fiz 30 cookies": adds the quantity to the product's stock and, when it has a recipe, takes recipe × size factor ×
   * quantity out of each supply, down to 0 at most (never refused; `ran_out` tells which ones were not enough).
   */
  async registerProduction(productId: string, storeId: string, data: ProductionRequest): Promise<ProductionResponse> {
    const quantity = data?.quantity;
    if (!Number.isInteger(quantity) || quantity <= 0 || quantity > MAX_PRODUCTION) throw new Error('quantity must be a positive integer');
    const q = await this.ensureQueries();
    const product = isUuid(productId) ? await q.findProductById(productId, storeId) : null;
    if (!product) throw new Error('Product not found');
    let factor = 1;
    if (data.product_size_id !== undefined && data.product_size_id !== null && data.product_size_id !== '') {
      const size = ((product.sizes ?? []) as ProductSizeModel[]).find((s) => s.id === data.product_size_id);
      if (!size) throw new Error('Product size not found');
      factor = Number(size.recipe_factor ?? 1);
    }

    const ds = await createDataSource();
    const { lines, after } = await ds.transaction(async (m) => {
      await m.query('UPDATE products SET amount = amount + $3, updated_at = NOW() WHERE id = $1 AND store_id = $2', [productId, storeId, quantity]);
      const recipe = await findRecipe(m, storeId, productId);
      const used = recipe.map((l) => ({ ...l, used: round4(l.quantity * factor * quantity) }));
      return { lines: used, after: await consumeSupplies(m, storeId, used) };
    });
    return {
      product: await this.getProduct(productId, storeId),
      has_recipe: lines.length > 0,
      supplies: lines.map((l) => {
        const s = after.get(l.supply_id)!;
        return { supply_id: l.supply_id, supply_name: l.supply_name, unit_measure: l.unit_measure, used: l.used, amount: s.amount, ran_out: s.before < l.used };
      }),
    };
  }

  /** Replaces the recipe (an empty list removes it) and the markup. Supplies must be the store's, each once. */
  async setRecipe(productId: string, storeId: string, data: SetRecipeRequest): Promise<RecipeResponse> {
    const items = data?.items;
    if (!Array.isArray(items)) throw new Error('items must be a list');
    if (items.length > MAX_RECIPE_ITEMS) throw new Error(`A recipe can have at most ${MAX_RECIPE_ITEMS} supplies`);
    for (const i of items) {
      if (!i || !isUuid(i.supply_id)) throw new Error('Each item needs a supply_id');
      if (typeof i.quantity !== 'number' || !Number.isFinite(i.quantity) || i.quantity <= 0 || i.quantity >= 1e8) {
        throw new Error('Item quantity must be a number greater than 0');
      }
    }
    const supplyIds = items.map((i) => i.supply_id);
    if (new Set(supplyIds).size !== supplyIds.length) throw new Error('A supply appears twice in the recipe');
    const markup = data.markup_percent ?? null;
    if (markup !== null && (typeof markup !== 'number' || !Number.isFinite(markup) || markup < 0 || markup > 99999)) {
      throw new Error('markup_percent must be a number from 0 to 99999');
    }

    const q = await this.ensureQueries();
    if (!(await q.findProductById(productId, storeId))) throw new Error('Product not found');
    const ds = await createDataSource();
    const found = await ds.query('SELECT id FROM supplies WHERE store_id = $1 AND id = ANY($2::uuid[])', [storeId, supplyIds]);
    if (found.length !== supplyIds.length) throw new Error('Supply not found');

    await ds.transaction(async (m) => {
      await replaceRecipe(m, storeId, productId, items.map((i) => ({ supply_id: i.supply_id, quantity: round4(i.quantity) })));
      await m.query('UPDATE products SET markup_percent = $3, updated_at = NOW() WHERE id = $1 AND store_id = $2', [productId, storeId, markup]);
    });
    return this.getRecipe(productId, storeId);
  }

  private markup(p: ProductModel): number | null {
    return p.markup_percent == null ? null : Number(p.markup_percent);
  }

  // ==================== Sizes ====================

  async addSize(
    productId: string,
    storeId: string,
    data: CreateProductSizeRequest
  ): Promise<ProductSizeResponse> {
    const q = await this.ensureQueries();
    const product = await q.findProductById(productId, storeId);
    if (!product) throw new Error('Product not found');

    const size = await q.createSize({
      product_id: productId,
      store_id: storeId,
      name: data.name,
      active: true,
      recipe_factor: data.recipe_factor === undefined ? 1 : recipeFactor(data.recipe_factor),
    });
    return this.mapSize(size);
  }

  async listSizes(productId: string, storeId: string): Promise<ProductSizeResponse[]> {
    const q = await this.ensureQueries();
    const product = await q.findProductById(productId, storeId);
    if (!product) throw new Error('Product not found');

    const sizes = await q.findSizesByProduct(productId, storeId);
    return sizes.map((s) => this.mapSize(s));
  }

  async updateSize(
    sizeId: string,
    productId: string,
    storeId: string,
    data: UpdateProductSizeRequest
  ): Promise<ProductSizeResponse> {
    const changes = pick(data, ['name', 'active', 'recipe_factor']);
    if (changes.recipe_factor !== undefined) recipeFactor(changes.recipe_factor);
    const q = await this.ensureQueries();
    const size = await q.findSizeById(sizeId, storeId);
    if (!size || size.product_id !== productId) throw new Error('Size not found');

    const updated = await q.updateSize(sizeId, storeId, { ...changes, updated_at: new Date() });
    return this.mapSize(updated!);
  }

  async deleteSize(sizeId: string, productId: string, storeId: string): Promise<void> {
    const q = await this.ensureQueries();
    const size = await q.findSizeById(sizeId, storeId);
    if (!size || size.product_id !== productId) throw new Error('Size not found');
    await q.deleteSize(sizeId, storeId);
  }

  // ==================== Mappers ====================

  /**
   * Imports products with price and opening stock from a spreadsheet. `dry_run` only reports. The
   * category is matched by name against the platform's active categories. `default_amount` is the stock of
   * rows that do not inform one. A product whose name already exists (or repeats in the file) is skipped.
   */
  async importProducts(storeId: string, rows: ProductImportRow[], options: { dry_run?: boolean; default_amount?: number } = {}): Promise<ImportResult> {
    const defaultAmount = options.default_amount ?? 0;
    if (!Number.isInteger(defaultAmount) || defaultAmount < 0 || defaultAmount > 2147483647) {
      throw new Error('default_amount must be a whole number, 0 or more');
    }
    const ds = await createDataSource();
    const existing = await ds.getRepository(ProductModel).find({ where: { store_id: storeId }, select: ['name'] });
    const names = new Set(existing.map((p) => normalizeText(p.name)));
    const categories = new Map<string, string>(
      (await ds.getRepository(CategoryModel).find({ where: { active: true } })).map((c) => [normalizeText(c.name), c.id])
    );

    return runImport(rows, options.dry_run === true, {
      prepare: (raw) => prepareProductRow(raw, categories, defaultAmount),
      check: (data) => {
        const key = normalizeText(data.name);
        if (names.has(key)) return 'name';
        names.add(key);
        return undefined;
      },
      insert: (items) => bulkInsert(ds, ProductModel, items.map((i) => ({ ...i, store_id: storeId }))),
    });
  }

  private mapProduct(p: ProductModel): ProductResponse {
    return {
      id: p.id,
      store_id: p.store_id,
      category_id: p.category_id,
      name: p.name,
      description: p.description,
      price: Number(p.price),
      amount: Number(p.amount ?? 0),
      active: p.active,
      price_mode: p.price_mode ?? 'fixed',
      price_tiers: [],
      markup_percent: this.markup(p),
      has_recipe: false,
      cost: null,
      sizes: (p.sizes as ProductSizeModel[] | undefined)?.map((s) => this.mapSize(s)),
      created_at: p.created_at,
      updated_at: p.updated_at,
    };
  }

  private mapSize(s: ProductSizeModel): ProductSizeResponse {
    return {
      id: s.id,
      product_id: s.product_id,
      store_id: s.store_id,
      name: s.name,
      active: s.active,
      recipe_factor: Number(s.recipe_factor ?? 1),
      created_at: s.created_at,
      updated_at: s.updated_at,
    };
  }
}

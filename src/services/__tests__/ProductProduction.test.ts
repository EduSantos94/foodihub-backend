import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ProductService } from '../ProductService.js';
import { createDataSource } from '../../database/connection.js';

const recipe = vi.hoisted(() => ({ findRecipe: vi.fn(), consumeSupplies: vi.fn(), findProductCosts: vi.fn() }));
vi.mock('../../database/queries/recipeQueries.js', async (original) => ({
  ...(await original<typeof import('../../database/queries/recipeQueries.js')>()),
  ...recipe,
}));
vi.mock('../../database/queries/priceTierQueries.js', () => ({ findPriceTiers: async () => new Map() }));
vi.mock('../../database/connection.js', () => ({ createDataSource: vi.fn() }));

const STORE = 'store-1';
const PRODUCT = '11111111-1111-4111-8111-111111111111';
const SIZE_G = '22222222-2222-4222-8222-222222222222';
const size = (id: string, name: string, recipe_factor: string, active = true) => ({ id, name, recipe_factor, active, product_id: PRODUCT, store_id: STORE });
const product = { id: PRODUCT, store_id: STORE, name: 'Cookie de teste', price: '8', amount: 40, active: true, sizes: [size(SIZE_G, 'G', '1.500'), size('s-p', 'P', '0.500'), size('s-x', 'Velho', '3', false)] };
const line = (supply_id: string, quantity: number, unit_cost: number | null = 1) => ({ supply_id, supply_name: supply_id.toUpperCase(), unit_measure: 'kg', active: true, quantity, unit_cost });

describe('ProductService: sizes, size costs and production', () => {
  let service: ProductService;
  let q: any;
  let sql: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    sql = vi.fn().mockResolvedValue([]);
    (createDataSource as any).mockResolvedValue({ query: sql, transaction: (cb: any) => cb({ query: sql }) });
    recipe.findProductCosts.mockResolvedValue(new Map());
    service = new ProductService();
    q = {
      findProductById: vi.fn().mockResolvedValue(product),
      createSize: vi.fn(async (d) => ({ ...d, id: 'new' })),
      findSizeById: vi.fn().mockResolvedValue(size('s-p', 'P', '1')),
      updateSize: vi.fn(async (_id, _s, d) => ({ ...size('s-p', 'P', '1'), ...d })),
    };
    (service as any).queries = q;
  });

  describe('recipe_factor on sizes', () => {
    it('defaults to 1 and is returned as a number', async () => {
      const r = await service.addSize(PRODUCT, STORE, { name: 'M' });
      expect(q.createSize).toHaveBeenCalledWith(expect.objectContaining({ recipe_factor: 1 }));
      expect(r.recipe_factor).toBe(1);
      expect((await service.addSize(PRODUCT, STORE, { name: 'G', recipe_factor: 1.5 })).recipe_factor).toBe(1.5);
    });

    it('is whitelisted on update', async () => {
      const r = await service.updateSize('s-p', PRODUCT, STORE, { recipe_factor: 0.25, store_id: 'other' } as any);
      expect(q.updateSize).toHaveBeenCalledWith('s-p', STORE, expect.not.objectContaining({ store_id: 'other' }));
      expect(r.recipe_factor).toBe(0.25);
    });

    it.each([0, -1, 100.5, 1.2345, '1.5', null, NaN])('rejects %s', async (v) => {
      const msg = 'recipe_factor must be a number greater than 0 and at most 100';
      await expect(service.addSize(PRODUCT, STORE, { name: 'X', recipe_factor: v as any })).rejects.toThrow(msg);
      await expect(service.updateSize('s-p', PRODUCT, STORE, { recipe_factor: v as any })).rejects.toThrow(msg);
    });
  });

  describe('getRecipe size_costs', () => {
    it('gives cost × factor of the active sizes, by factor', async () => {
      recipe.findRecipe.mockResolvedValue([line('farinha', 0.2, 5), line('acucar', 0.1, 3.3333)]);
      const r = await service.getRecipe(PRODUCT, STORE);
      expect(r.cost).toBe(1.3333);
      expect(r.size_costs).toEqual([
        { size_id: 's-p', name: 'P', recipe_factor: 0.5, cost: 0.6667 },
        { size_id: SIZE_G, name: 'G', recipe_factor: 1.5, cost: 2 },
      ]);
    });

    it('cost is null when the product cost is unknown, and the list is empty without sizes', async () => {
      recipe.findRecipe.mockResolvedValue([line('farinha', 0.2, null)]);
      expect((await service.getRecipe(PRODUCT, STORE)).size_costs.map((s) => s.cost)).toEqual([null, null]);
      q.findProductById.mockResolvedValue({ ...product, sizes: [] });
      expect((await service.getRecipe(PRODUCT, STORE)).size_costs).toEqual([]);
    });
  });

  describe('registerProduction', () => {
    it('adds to the product and takes recipe × factor × quantity from the supplies, flagging the ones that ran out', async () => {
      recipe.findRecipe.mockResolvedValue([line('farinha', 0.2), line('ovo', 1)]);
      recipe.consumeSupplies.mockResolvedValue(new Map([['farinha', { before: 10, amount: 1 }], ['ovo', { before: 20, amount: 0 }]]));
      const r = await service.registerProduction(PRODUCT, STORE, { quantity: 30, product_size_id: SIZE_G });

      expect(sql).toHaveBeenCalledWith(expect.stringContaining('amount = amount + $3'), [PRODUCT, STORE, 30]);
      expect(recipe.consumeSupplies).toHaveBeenCalledWith(expect.anything(), STORE, [expect.objectContaining({ supply_id: 'farinha', used: 9 }), expect.objectContaining({ supply_id: 'ovo', used: 45 })]);
      expect(r.has_recipe).toBe(true);
      expect(r.product.id).toBe(PRODUCT);
      expect(r.supplies).toEqual([
        { supply_id: 'farinha', supply_name: 'FARINHA', unit_measure: 'kg', used: 9, amount: 1, ran_out: false },
        { supply_id: 'ovo', supply_name: 'OVO', unit_measure: 'kg', used: 45, amount: 0, ran_out: true },
      ]);
    });

    it('without a recipe only adds to the product', async () => {
      recipe.findRecipe.mockResolvedValue([]);
      recipe.consumeSupplies.mockResolvedValue(new Map());
      const r = await service.registerProduction(PRODUCT, STORE, { quantity: 5 });
      expect(sql).toHaveBeenCalledWith(expect.stringContaining('amount = amount + $3'), [PRODUCT, STORE, 5]);
      expect(recipe.consumeSupplies).toHaveBeenCalledWith(expect.anything(), STORE, []);
      expect(r).toMatchObject({ has_recipe: false, supplies: [] });
    });

    it('without a size the factor is 1', async () => {
      recipe.findRecipe.mockResolvedValue([line('farinha', 0.2)]);
      recipe.consumeSupplies.mockResolvedValue(new Map([['farinha', { before: 10, amount: 8 }]]));
      await service.registerProduction(PRODUCT, STORE, { quantity: 10 });
      expect(recipe.consumeSupplies.mock.calls[0][2][0].used).toBe(2);
    });

    it.each([0, -1, 1.5, 100001, '3', undefined])('rejects quantity %s', async (quantity) => {
      await expect(service.registerProduction(PRODUCT, STORE, { quantity } as any)).rejects.toThrow('quantity must be a positive integer');
      expect(sql).not.toHaveBeenCalled();
    });

    it('rejects a product or size of another product/store', async () => {
      await expect(service.registerProduction(PRODUCT, STORE, { quantity: 1, product_size_id: 'other-size' })).rejects.toThrow('Product size not found');
      q.findProductById.mockResolvedValue(null);
      await expect(service.registerProduction(PRODUCT, STORE, { quantity: 1 })).rejects.toThrow('Product not found');
      await expect(service.registerProduction('not-a-uuid', STORE, { quantity: 1 })).rejects.toThrow('Product not found');
      expect(sql).not.toHaveBeenCalled();
    });
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ProductService } from '../ProductService.js';
import { ProductQueries } from '../../database/queries/ProductQueries.js';
import { createDataSource } from '../../database/connection.js';

const tierQueries = vi.hoisted(() => ({ findPriceTiers: vi.fn(), replacePriceTiers: vi.fn() }));
vi.mock('../../database/queries/priceTierQueries.js', () => tierQueries);

// No recipes: every product and supply comes back without a cost
vi.mock('../../database/queries/recipeQueries.js', async (original) => ({
  ...(await original<typeof import('../../database/queries/recipeQueries.js')>()),
  findProductCosts: async () => new Map(),
  findSupplyCosts: async () => new Map(),
}));
vi.mock('../../database/connection.js', () => ({
  createDataSource: vi.fn(),
}));

describe('ProductService', () => {
  let service: ProductService;
  let mockQueries: any;

  const mockStoreId = 'store-123';
  const mockProductId = 'product-456';

  beforeEach(() => {
    vi.clearAllMocks();
    tierQueries.findPriceTiers.mockResolvedValue(new Map());
    service = new ProductService();
    mockQueries = {
      createProduct: vi.fn(),
      findCategoryById: vi.fn().mockResolvedValue({ id: 'cat-1', active: true }),
      findProductById: vi.fn(),
      findAllByStore: vi.fn(),
      updateProduct: vi.fn(),
      softDeleteProduct: vi.fn(),
      createSize: vi.fn(),
      findSizeById: vi.fn(),
      findSizesByProduct: vi.fn(),
      updateSize: vi.fn(),
      deleteSize: vi.fn(),
    } as any;
  });

  describe('createProduct', () => {
    it('should create a product successfully', async () => {
      const data = { name: 'Pizza', price: 25.5, description: 'Delicious pizza', amount: 10, category_id: 'cat-1' };
      const mockProduct = {
        id: mockProductId,
        store_id: mockStoreId,
        ...data,
        active: true,
        created_at: new Date(),
        updated_at: new Date(),
      };

      mockQueries.createProduct.mockResolvedValue(mockProduct);
      (service as any).queries = mockQueries;

      const result = await service.createProduct(mockStoreId, data);

      expect(result.name).toBe('Pizza');
      expect(result.price).toBe(25.5);
      expect(result.amount).toBe(10);
      expect(result.category_id).toBe('cat-1');
      expect(result.active).toBe(true);
      expect(mockQueries.createProduct).toHaveBeenCalledWith(
        expect.objectContaining({
          store_id: mockStoreId,
          name: 'Pizza',
          price: 25.5,
          amount: 10,
          category_id: 'cat-1',
          active: true,
        })
      );
    });

    it('should default amount to 0 when not provided', async () => {
      const data = { name: 'Pizza', price: 25.5 };
      const mockProduct = {
        id: mockProductId,
        store_id: mockStoreId,
        name: 'Pizza',
        price: 25.5,
        amount: 0,
        active: true,
        created_at: new Date(),
        updated_at: new Date(),
      };

      mockQueries.createProduct.mockResolvedValue(mockProduct);
      (service as any).queries = mockQueries;

      const result = await service.createProduct(mockStoreId, data);
      expect(result.amount).toBe(0);
    });
  });

  describe('getProduct', () => {
    it('should get product by id', async () => {
      const mockProduct = {
        id: mockProductId,
        store_id: mockStoreId,
        name: 'Pizza',
        price: 25.5,
        amount: 5,
        category_id: 'cat-1',
        active: true,
        sizes: [],
        created_at: new Date(),
        updated_at: new Date(),
      };

      mockQueries.findProductById.mockResolvedValue(mockProduct);
      (service as any).queries = mockQueries;

      const result = await service.getProduct(mockProductId, mockStoreId);

      expect(result.name).toBe('Pizza');
      expect(result.id).toBe(mockProductId);
      expect(result.amount).toBe(5);
      expect(result.category_id).toBe('cat-1');
      expect(mockQueries.findProductById).toHaveBeenCalledWith(mockProductId, mockStoreId);
    });

    it('should throw error if product not found', async () => {
      mockQueries.findProductById.mockResolvedValue(null);
      (service as any).queries = mockQueries;

      await expect(service.getProduct(mockProductId, mockStoreId)).rejects.toThrow(
        'Product not found'
      );
    });
  });

  describe('categories are selected, never invented', () => {
    it('should reject a category that does not exist', async () => {
      mockQueries.findCategoryById.mockResolvedValue(null);
      (service as any).queries = mockQueries;
      await expect(service.createProduct(mockStoreId, { name: 'x', price: 1, category_id: 'nope' })).rejects.toThrow('Category not found');
      expect(mockQueries.createProduct).not.toHaveBeenCalled();
    });

    it('should reject an inactive category', async () => {
      mockQueries.findCategoryById.mockResolvedValue({ id: 'cat-1', active: false });
      (service as any).queries = mockQueries;
      await expect(service.createProduct(mockStoreId, { name: 'x', price: 1, category_id: 'cat-1' })).rejects.toThrow('inactive');
    });

    it('should not look the category up when none is given', async () => {
      mockQueries.createProduct.mockResolvedValue({ id: 'p', store_id: mockStoreId, name: 'x', price: 1, amount: 0, active: true });
      (service as any).queries = mockQueries;
      await service.createProduct(mockStoreId, { name: 'x', price: 1 });
      expect(mockQueries.findCategoryById).not.toHaveBeenCalled();
    });

    it('should validate a new category on update but keep the current one even if it became inactive', async () => {
      const existing = { id: mockProductId, store_id: mockStoreId, name: 'x', price: 1, amount: 0, active: true, category_id: 'cat-old' };
      mockQueries.findProductById.mockResolvedValue(existing);
      mockQueries.updateProduct.mockResolvedValue(existing);
      (service as any).queries = mockQueries;

      await service.updateProduct(mockProductId, mockStoreId, { category_id: 'cat-old' });
      expect(mockQueries.findCategoryById).not.toHaveBeenCalled();

      mockQueries.findCategoryById.mockResolvedValue(null);
      await expect(service.updateProduct(mockProductId, mockStoreId, { category_id: 'cat-new' })).rejects.toThrow('Category not found');
    });
  });

  describe('update only accepts documented fields', () => {
    it('should drop store_id, deleted_at and other unknown properties', async () => {
      const existing = { id: mockProductId, store_id: mockStoreId, name: 'x', price: 1, amount: 0, active: true };
      mockQueries.findProductById.mockResolvedValue(existing);
      mockQueries.updateProduct.mockResolvedValue(existing);
      (service as any).queries = mockQueries;

      await service.updateProduct(mockProductId, mockStoreId, { name: 'y', store_id: 'other-store', deleted_at: new Date() } as any);

      const changes = mockQueries.updateProduct.mock.calls[0][2];
      expect(changes.name).toBe('y');
      expect(changes).not.toHaveProperty('store_id');
      expect(changes).not.toHaveProperty('deleted_at');
    });
  });

  describe('updateProduct', () => {
    it('should update product successfully', async () => {
      const updateData = { name: 'Updated Pizza', price: 30, amount: 20 };
      const mockProduct = {
        id: mockProductId,
        store_id: mockStoreId,
        name: 'Updated Pizza',
        price: 30,
        amount: 20,
        active: true,
        created_at: new Date(),
        updated_at: new Date(),
      };

      mockQueries.findProductById.mockResolvedValue(mockProduct);
      mockQueries.updateProduct.mockResolvedValue(mockProduct);
      (service as any).queries = mockQueries;

      const result = await service.updateProduct(mockProductId, mockStoreId, updateData);

      expect(result.name).toBe('Updated Pizza');
      expect(result.price).toBe(30);
      expect(result.amount).toBe(20);
      expect(mockQueries.updateProduct).toHaveBeenCalled();
    });

    it('should throw error if product not found on update', async () => {
      mockQueries.findProductById.mockResolvedValue(null);
      (service as any).queries = mockQueries;

      await expect(
        service.updateProduct(mockProductId, mockStoreId, { name: 'New' })
      ).rejects.toThrow('Product not found');
    });
  });

  describe('deleteProduct', () => {
    it('should delete product successfully', async () => {
      const mockProduct = {
        id: mockProductId,
        store_id: mockStoreId,
        name: 'Pizza',
        active: true,
      };

      mockQueries.findProductById.mockResolvedValue(mockProduct);
      mockQueries.softDeleteProduct.mockResolvedValue(true);
      (service as any).queries = mockQueries;

      await service.deleteProduct(mockProductId, mockStoreId);

      expect(mockQueries.softDeleteProduct).toHaveBeenCalledWith(mockProductId, mockStoreId);
    });

    it('should throw error if product not found on delete', async () => {
      mockQueries.findProductById.mockResolvedValue(null);
      (service as any).queries = mockQueries;

      await expect(service.deleteProduct(mockProductId, mockStoreId)).rejects.toThrow(
        'Product not found'
      );
    });
  });

  describe('addSize', () => {
    it('should add size to product', async () => {
      const sizeData = { name: 'P' };
      const mockProduct = { id: mockProductId, store_id: mockStoreId } as any;
      const mockSize = {
        id: 'size-123',
        product_id: mockProductId,
        store_id: mockStoreId,
        name: 'P',
        active: true,
        created_at: new Date(),
        updated_at: new Date(),
      };

      mockQueries.findProductById.mockResolvedValue(mockProduct);
      mockQueries.createSize.mockResolvedValue(mockSize);
      (service as any).queries = mockQueries;

      const result = await service.addSize(mockProductId, mockStoreId, sizeData);

      expect(result.name).toBe('P');
      expect(mockQueries.createSize).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'P', product_id: mockProductId, store_id: mockStoreId })
      );
    });

    it('should throw error if product not found', async () => {
      mockQueries.findProductById.mockResolvedValue(null);
      (service as any).queries = mockQueries;

      await expect(
        service.addSize(mockProductId, mockStoreId, { name: 'P' })
      ).rejects.toThrow('Product not found');
    });
  });

  describe('listSizes', () => {
    it('should list sizes for product', async () => {
      const mockProduct = { id: mockProductId, store_id: mockStoreId } as any;
      const mockSizes = [
        {
          id: 'size-1',
          product_id: mockProductId,
          store_id: mockStoreId,
          name: 'P',
          active: true,
          created_at: new Date(),
          updated_at: new Date(),
        },
        {
          id: 'size-2',
          product_id: mockProductId,
          store_id: mockStoreId,
          name: 'G',
          active: true,
          created_at: new Date(),
          updated_at: new Date(),
        },
      ];

      mockQueries.findProductById.mockResolvedValue(mockProduct);
      mockQueries.findSizesByProduct.mockResolvedValue(mockSizes);
      (service as any).queries = mockQueries;

      const result = await service.listSizes(mockProductId, mockStoreId);

      expect(result).toHaveLength(2);
      expect(result[0].name).toBe('P');
      expect(result[1].name).toBe('G');
    });
  });

  describe('updateSize', () => {
    it('should update size successfully', async () => {
      const sizeId = 'size-1';
      const updateData = { name: 'M' };
      const mockSize = {
        id: sizeId,
        product_id: mockProductId,
        store_id: mockStoreId,
        name: 'M',
        active: true,
        created_at: new Date(),
        updated_at: new Date(),
      };

      mockQueries.findSizeById.mockResolvedValue(mockSize);
      mockQueries.updateSize.mockResolvedValue(mockSize);
      (service as any).queries = mockQueries;

      const result = await service.updateSize(sizeId, mockProductId, mockStoreId, updateData);

      expect(result.name).toBe('M');
      expect(mockQueries.updateSize).toHaveBeenCalled();
    });

    it('should throw error if size not found', async () => {
      mockQueries.findSizeById.mockResolvedValue(null);
      (service as any).queries = mockQueries;

      await expect(
        service.updateSize('size-1', mockProductId, mockStoreId, { name: 'M' })
      ).rejects.toThrow('Size not found');
    });
  });

  describe('deleteSize', () => {
    it('should delete size successfully', async () => {
      const sizeId = 'size-1';
      const mockSize = {
        id: sizeId,
        product_id: mockProductId,
        store_id: mockStoreId,
      };

      mockQueries.findSizeById.mockResolvedValue(mockSize);
      mockQueries.deleteSize.mockResolvedValue(true);
      (service as any).queries = mockQueries;

      await service.deleteSize(sizeId, mockProductId, mockStoreId);

      expect(mockQueries.deleteSize).toHaveBeenCalledWith(sizeId, mockStoreId);
    });
  });

  describe('price modes', () => {
    const product = { id: mockProductId, store_id: mockStoreId, name: 'Cookie', price: '10.00', amount: 0, active: true, price_mode: 'tiered' };
    const manager = { query: vi.fn() };

    beforeEach(() => {
      (service as any).queries = mockQueries;
      vi.mocked(createDataSource).mockResolvedValue({ transaction: (fn: any) => fn(manager) } as any);
    });

    it('creates with price_mode (fixed by default) and rejects an unknown one', async () => {
      mockQueries.createProduct.mockImplementation(async (d: any) => ({ id: mockProductId, ...d }));
      expect((await service.createProduct(mockStoreId, { name: 'Outros', price: 0, price_mode: 'open' })).price_mode).toBe('open');
      expect(mockQueries.createProduct.mock.calls[0][0].price_mode).toBe('open');
      const created = await service.createProduct(mockStoreId, { name: 'Bolo', price: 5 });
      expect(created).toMatchObject({ price_mode: 'fixed', price_tiers: [] });
      await expect(service.createProduct(mockStoreId, { name: 'x', price: 1, price_mode: 'free' as any })).rejects.toThrow('price_mode must be fixed, open or tiered');
    });

    it('updates price_mode and answers with the tiers', async () => {
      mockQueries.findProductById.mockResolvedValue(product);
      mockQueries.updateProduct.mockResolvedValue(product);
      tierQueries.findPriceTiers.mockResolvedValue(new Map([[mockProductId, [{ min_quantity: 10, unit_price: 9 }]]]));
      const result = await service.updateProduct(mockProductId, mockStoreId, { price_mode: 'tiered' });
      expect(mockQueries.updateProduct.mock.calls[0][2].price_mode).toBe('tiered');
      expect(result).toMatchObject({ price_mode: 'tiered', price_tiers: [{ min_quantity: 10, unit_price: 9 }] });
      await expect(service.updateProduct(mockProductId, mockStoreId, { price_mode: 'x' as any })).rejects.toThrow('price_mode');
    });

    it('lists the tiers of the whole page in one query', async () => {
      mockQueries.findAllByStore.mockResolvedValue([[product, { ...product, id: 'p2', price_mode: 'fixed' }], 2]);
      tierQueries.findPriceTiers.mockResolvedValue(new Map([[mockProductId, [{ min_quantity: 10, unit_price: 9 }]]]));
      const { data } = await service.listProducts(mockStoreId, {});
      expect(tierQueries.findPriceTiers).toHaveBeenCalledTimes(1);
      expect(tierQueries.findPriceTiers.mock.calls[0][2]).toEqual([mockProductId, 'p2']);
      expect(data.map((p) => p.price_tiers)).toEqual([[{ min_quantity: 10, unit_price: 9 }], []]);
    });

    it('replaces the tiers sorted, in a transaction', async () => {
      mockQueries.findProductById.mockResolvedValue(product);
      const tiers = await service.setPriceTiers(mockProductId, mockStoreId, { tiers: [{ min_quantity: 20, unit_price: 8 }, { min_quantity: 10, unit_price: 9 }] });
      expect(tiers).toEqual([{ min_quantity: 10, unit_price: 9 }, { min_quantity: 20, unit_price: 8 }]);
      expect(tierQueries.replacePriceTiers).toHaveBeenCalledWith(manager, mockProductId, tiers);
    });

    it('validates the tiers before touching the product', async () => {
      await expect(service.setPriceTiers(mockProductId, mockStoreId, {} as any)).rejects.toThrow('tiers must be a list');
      await expect(service.setPriceTiers(mockProductId, mockStoreId, { tiers: [{ min_quantity: 1, unit_price: 9 }] })).rejects.toThrow('min_quantity');
      expect(mockQueries.findProductById).not.toHaveBeenCalled();
    });

    it('answers 404 for a product of another store', async () => {
      mockQueries.findProductById.mockResolvedValue(null);
      await expect(service.getPriceTiers(mockProductId, mockStoreId)).rejects.toThrow('Product not found');
      await expect(service.setPriceTiers(mockProductId, mockStoreId, { tiers: [] })).rejects.toThrow('Product not found');
      expect(tierQueries.replacePriceTiers).not.toHaveBeenCalled();
    });

    it('returns the tiers of a product', async () => {
      mockQueries.findProductById.mockResolvedValue(product);
      tierQueries.findPriceTiers.mockResolvedValue(new Map([[mockProductId, [{ min_quantity: 10, unit_price: 9 }]]]));
      expect(await service.getPriceTiers(mockProductId, mockStoreId)).toEqual([{ min_quantity: 10, unit_price: 9 }]);
    });
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SaleService } from '../SaleService.js';

// No recipes (unless a test says so): every product and supply comes back without a cost
const costs = vi.hoisted(() => ({ findProductCosts: vi.fn(async () => new Map()) }));
vi.mock('../../database/queries/recipeQueries.js', async (original) => ({
  ...(await original<typeof import('../../database/queries/recipeQueries.js')>()),
  findProductCosts: (...args: any[]) => (costs.findProductCosts as any)(...args),
  findSupplyCosts: async () => new Map(),
}));
vi.mock('../../database/connection.js', () => ({ createDataSource: vi.fn() }));
const tierQueries = vi.hoisted(() => ({ findPriceTiers: vi.fn() }));
vi.mock('../../database/queries/priceTierQueries.js', () => tierQueries);

describe('SaleService', () => {
  let service: SaleService;
  let mockQueries: any;
  let mockDispatcher: any;

  const storeId = 'store-123';
  const userId = 'user-1';
  const saleId = 'sale-456';

  const product = { id: 'prod-1', store_id: storeId, name: 'Cookie', price: '4.50', amount: 250, active: true };

  const savedSale = {
    id: saleId,
    store_id: storeId,
    subtotal: '9.00',
    discount: '0.00',
    tax: '0.00',
    total_amount: '9.00',
    status: 'pending',
    payment_method: 'cash',
    payment_status: 'pending',
    delivery_type: 'takeout',
    items: [
      { id: 'i1', sale_id: saleId, product_id: 'prod-1', product_name: 'Cookie', quantity: 2, unit_price: '4.50', total_price: '9.00' },
    ],
    integrations: [],
    created_at: new Date(),
    updated_at: new Date(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    tierQueries.findPriceTiers.mockResolvedValue(new Map());
    service = new SaleService();
    mockQueries = {
      findProductById: vi.fn(),
      findProductSize: vi.fn(),
      findCustomerById: vi.fn(),
      findIntegrationById: vi.fn(),
      createSaleWithItems: vi.fn(),
      findSaleById: vi.fn(),
      findAllByStore: vi.fn(),
      findCustomerNames: vi.fn().mockResolvedValue(new Map()),
      customerSummary: vi.fn(),
      customerHabits: vi.fn(),
      updateSale: vi.fn(),
      cancelSale: vi.fn(),
    };
    mockDispatcher = { enqueue: vi.fn().mockResolvedValue(1) };
    (service as any).queries = mockQueries;
    (service as any).dispatcher = mockDispatcher;
  });

  describe('createSale', () => {
    it('should snapshot product name/price and calculate totals', async () => {
      mockQueries.findProductById.mockResolvedValue(product);
      mockQueries.createSaleWithItems.mockResolvedValue(saleId);
      mockQueries.findSaleById.mockResolvedValue(savedSale);

      const result = await service.createSale(storeId, userId, {
        discount: 1,
        tax: 0.5,
        items: [{ product_id: 'prod-1', quantity: 2 }],
      });

      const [saleData, items] = mockQueries.createSaleWithItems.mock.calls[0];
      expect(saleData).toMatchObject({
        store_id: storeId,
        created_by: userId,
        subtotal: 9,
        discount: 1,
        tax: 0.5,
        total_amount: 8.5,
        status: 'pending',
        payment_status: 'pending',
      });
      expect(items[0]).toMatchObject({ product_name: 'Cookie', unit_price: 4.5, total_price: 9, quantity: 2 });
      expect(result.total_amount).toBe(9);
      expect(result.items).toHaveLength(1);
      expect(mockDispatcher.enqueue).toHaveBeenCalledWith(storeId, 'order.created', expect.objectContaining({ id: saleId }));
    });

    it('should not fail the sale if queuing the webhook fails', async () => {
      mockQueries.findProductById.mockResolvedValue(product);
      mockQueries.createSaleWithItems.mockResolvedValue(saleId);
      mockQueries.findSaleById.mockResolvedValue(savedSale);
      mockDispatcher.enqueue.mockRejectedValue(new Error('db down'));
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const result = await service.createSale(storeId, userId, { items: [{ product_id: 'prod-1', quantity: 2 }] });

      expect(result.id).toBe(saleId);
      spy.mockRestore();
    });

    it('takes credit card installments (default 1) and refuses them on other methods', async () => {
      mockQueries.findProductById.mockResolvedValue(product);
      mockQueries.createSaleWithItems.mockResolvedValue(saleId);
      mockQueries.findSaleById.mockResolvedValue({ ...savedSale, payment_method: 'credit_card', installments: 3 });
      const items = [{ product_id: 'prod-1', quantity: 2 }];

      const result = await service.createSale(storeId, userId, { payment_method: 'credit_card', installments: 3, items });
      expect(mockQueries.createSaleWithItems.mock.calls[0][0]).toMatchObject({ payment_method: 'credit_card', installments: 3 });
      expect(result.installments).toBe(3);
      await service.createSale(storeId, userId, { items });
      expect(mockQueries.createSaleWithItems.mock.calls[1][0]).toMatchObject({ installments: 1 });

      await expect(service.createSale(storeId, userId, { payment_method: 'debit_card', installments: 2, items })).rejects.toThrow(
        'installments above 1 are only for credit card'
      );
      for (const bad of [0, 25, 1.5]) {
        await expect(service.createSale(storeId, userId, { payment_method: 'credit_card', installments: bad, items })).rejects.toThrow(
          'installments must be a whole number from 1 to 24'
        );
      }
    });

    it('should throw if there are no items', async () => {
      await expect(service.createSale(storeId, userId, { items: [] })).rejects.toThrow('at least one item');
    });

    it('should throw for non-positive or fractional quantity', async () => {
      await expect(
        service.createSale(storeId, userId, { items: [{ product_id: 'prod-1', quantity: 0 }] })
      ).rejects.toThrow('positive integer');
      await expect(
        service.createSale(storeId, userId, { items: [{ product_id: 'prod-1', quantity: 1.5 }] })
      ).rejects.toThrow('positive integer');
    });

    it('should throw if product is not found in the store', async () => {
      mockQueries.findProductById.mockResolvedValue(null);
      await expect(
        service.createSale(storeId, userId, { items: [{ product_id: 'other', quantity: 1 }] })
      ).rejects.toThrow('Product not found');
      expect(mockQueries.createSaleWithItems).not.toHaveBeenCalled();
    });

    it('should throw if product is inactive', async () => {
      mockQueries.findProductById.mockResolvedValue({ ...product, active: false });
      await expect(
        service.createSale(storeId, userId, { items: [{ product_id: 'prod-1', quantity: 1 }] })
      ).rejects.toThrow('inactive');
    });

    it('should throw if customer is not found', async () => {
      mockQueries.findCustomerById.mockResolvedValue(null);
      await expect(
        service.createSale(storeId, userId, { customer_id: 'c1', items: [{ product_id: 'prod-1', quantity: 1 }] })
      ).rejects.toThrow('Customer not found');
    });

    it('should throw if integration is not found', async () => {
      mockQueries.findIntegrationById.mockResolvedValue(null);
      await expect(
        service.createSale(storeId, userId, {
          items: [{ product_id: 'prod-1', quantity: 1 }],
          integration: { integration_id: 'int-1', origin: 'ifood' },
        })
      ).rejects.toThrow('Integration not found');
    });

    it('should throw if discount exceeds the total', async () => {
      mockQueries.findProductById.mockResolvedValue(product);
      await expect(
        service.createSale(storeId, userId, { discount: 100, items: [{ product_id: 'prod-1', quantity: 1 }] })
      ).rejects.toThrow('discount cannot be greater');
    });

    it('should pass the integration record to the transaction', async () => {
      mockQueries.findProductById.mockResolvedValue(product);
      mockQueries.findIntegrationById.mockResolvedValue({ id: 'int-1' });
      mockQueries.createSaleWithItems.mockResolvedValue(saleId);
      mockQueries.findSaleById.mockResolvedValue(savedSale);

      await service.createSale(storeId, userId, {
        items: [{ product_id: 'prod-1', quantity: 1 }],
        integration: { integration_id: 'int-1', origin: 'ifood', external_id: 'EXT-1' },
      });

      expect(mockQueries.createSaleWithItems.mock.calls[0][2]).toMatchObject({
        integration_id: 'int-1',
        origin: 'ifood',
        external_id: 'EXT-1',
        sync_status: 'pending',
      });
    });

    it('should propagate insufficient stock errors', async () => {
      mockQueries.findProductById.mockResolvedValue(product);
      mockQueries.createSaleWithItems.mockRejectedValue(new Error('Insufficient stock for product prod-1'));
      await expect(
        service.createSale(storeId, userId, { items: [{ product_id: 'prod-1', quantity: 999 }] })
      ).rejects.toThrow('Insufficient stock');
    });
  });

  describe('createSale: price modes', () => {
    const sell = (items: any[]) => service.createSale(storeId, userId, { items });
    const savedItems = () => mockQueries.createSaleWithItems.mock.calls[0][1];
    beforeEach(() => {
      mockQueries.createSaleWithItems.mockResolvedValue(saleId);
      mockQueries.findSaleById.mockResolvedValue(savedSale);
      mockQueries.findProductSize.mockResolvedValue({ id: 'size' });
    });

    it('tiered: sums the product over every line, so every line gets the wholesale price', async () => {
      mockQueries.findProductById.mockResolvedValue({ ...product, price: '10.00', price_mode: 'tiered' });
      tierQueries.findPriceTiers.mockResolvedValue(new Map([['prod-1', [{ min_quantity: 10, unit_price: 9 }]]]));
      await sell([
        { product_id: 'prod-1', product_size_id: 's-choc', quantity: 6, unit_price: 1 },
        { product_id: 'prod-1', product_size_id: 's-van', quantity: 4 },
      ]);
      expect(tierQueries.findPriceTiers.mock.calls[0][2]).toEqual(['prod-1']);
      expect(savedItems().map((i: any) => [i.unit_price, i.total_price])).toEqual([[9, 54], [9, 36]]);
      expect(mockQueries.createSaleWithItems.mock.calls[0][0].subtotal).toBe(90);
    });

    it('cost snapshot: recipe cost × the size factor; no size is factor 1; unknown cost stays null', async () => {
      mockQueries.findProductById.mockImplementation(async (id: string) => ({ ...product, id }));
      mockQueries.findProductSize.mockResolvedValue({ id: 's-g', recipe_factor: '1.500' });
      costs.findProductCosts.mockResolvedValueOnce(new Map<string, number | null>([['prod-1', 2.3333], ['prod-2', null]]));
      await sell([
        { product_id: 'prod-1', product_size_id: 's-g', quantity: 1 },
        { product_id: 'prod-1', quantity: 1 },
        { product_id: 'prod-2', product_size_id: 's-g', quantity: 1 },
        { product_id: 'prod-3', quantity: 1 },
      ]);
      expect(savedItems().map((i: any) => i.unit_cost)).toEqual([3.5, 2.3333, null, null]);
    });

    it('tiered: below the first tier it is the product price', async () => {
      mockQueries.findProductById.mockResolvedValue({ ...product, price: '10.00', price_mode: 'tiered' });
      tierQueries.findPriceTiers.mockResolvedValue(new Map([['prod-1', [{ min_quantity: 10, unit_price: 9 }]]]));
      await sell([{ product_id: 'prod-1', quantity: 9 }]);
      expect(savedItems()[0].unit_price).toBe(10);
    });

    it('open: takes the price sent with the item and requires it', async () => {
      mockQueries.findProductById.mockResolvedValue({ ...product, name: 'Mini cookies', price: '0.00', price_mode: 'open' });
      await sell([{ product_id: 'prod-1', quantity: 2, unit_price: 7.5 }]);
      expect(savedItems()[0]).toMatchObject({ unit_price: 7.5, total_price: 15 });
      await expect(sell([{ product_id: 'prod-1', quantity: 1 }])).rejects.toThrow('Price is required for "Mini cookies"');
      await expect(sell([{ product_id: 'prod-1', quantity: 1, unit_price: 0 }])).rejects.toThrow('unit_price must be a number greater than 0');
      await expect(sell([{ product_id: 'prod-1', quantity: 1, unit_price: 1.005 }])).rejects.toThrow('greater than 0');
    });

    it('fixed: ignores a price sent by the client and does not look up tiers', async () => {
      mockQueries.findProductById.mockResolvedValue({ ...product, price_mode: 'fixed' });
      await sell([{ product_id: 'prod-1', quantity: 2, unit_price: 0.01 }]);
      expect(savedItems()[0].unit_price).toBe(4.5);
      expect(tierQueries.findPriceTiers.mock.calls[0][2]).toEqual([]);
    });
  });

  describe('getSale / listSales', () => {
    it('should return a sale', async () => {
      mockQueries.findSaleById.mockResolvedValue(savedSale);
      const result = await service.getSale(saleId, storeId);
      expect(result.id).toBe(saleId);
      expect(result.subtotal).toBe(9);
    });

    it('should throw if sale not found', async () => {
      mockQueries.findSaleById.mockResolvedValue(null);
      await expect(service.getSale('x', storeId)).rejects.toThrow('Sale not found');
    });

    it('should list with pagination and status filter', async () => {
      mockQueries.findAllByStore.mockResolvedValue([[savedSale], 1]);
      const result = await service.listSales(storeId, { page: 2, limit: 5, status: 'pending' });
      expect(mockQueries.findAllByStore).toHaveBeenCalledWith(storeId, 'pending', 5, 5, {
        customerId: undefined,
        search: undefined,
      });
      expect(result.pagination).toEqual({ page: 2, limit: 5, total: 1, total_pages: 1 });
      expect(result.summary).toBeUndefined();
    });

    it('should attach the linked customer name and pass the search on', async () => {
      const customerId = '11111111-1111-4111-8111-111111111111';
      mockQueries.findAllByStore.mockResolvedValue([[{ ...savedSale, customer_id: customerId }, savedSale], 2]);
      mockQueries.findCustomerNames.mockResolvedValue(new Map([[customerId, 'Ana Teste']]));
      const result = await service.listSales(storeId, { page: 1, limit: 10, search: 'ana' });
      expect(mockQueries.findAllByStore).toHaveBeenCalledWith(storeId, undefined, 0, 10, {
        customerId: undefined,
        search: 'ana',
      });
      expect(mockQueries.findCustomerNames).toHaveBeenCalledWith(storeId, [customerId]);
      expect(result.data[0].customer_name).toBe('Ana Teste');
    });

    it('should return the customer summary when filtering by customer', async () => {
      const customerId = '11111111-1111-4111-8111-111111111111';
      mockQueries.findCustomerById.mockResolvedValue({ id: customerId });
      mockQueries.customerSummary.mockResolvedValue({
        orders: 3, cancelled: 1, total_spent: '100.00', pending_amount: '20.00',
        first_order_at: new Date('2026-01-01'), last_order_at: new Date('2026-03-01'),
      });
      mockQueries.customerHabits.mockResolvedValue({
        channels: [{ channel: 'aiqfome', orders: 2, total: '70.00' }, { channel: 'store', orders: 1, total: '30.00' }],
        payments: [{ method: 'pix', orders: 2 }],
        products: [{ product_id: 'p1', name: 'Cookie Teste', quantity: 5, orders: 2 }],
      });
      mockQueries.findAllByStore.mockResolvedValue([[], 0]);
      const result = await service.listSales(storeId, { customer_id: customerId });
      expect(mockQueries.findCustomerById).toHaveBeenCalledWith(customerId, storeId);
      expect(mockQueries.customerHabits).toHaveBeenCalledWith(storeId, customerId);
      expect(result.summary).toMatchObject({
        orders: 3, cancelled: 1, total_spent: 100, pending_amount: 20, average_ticket: 33.33,
        channels: [{ channel: 'aiqfome', orders: 2, total: 70 }, { channel: 'store', orders: 1, total: 30 }],
        payment_methods: [{ method: 'pix', orders: 2 }],
        top_products: [{ product_id: 'p1', name: 'Cookie Teste', quantity: 5, orders: 2 }],
      });
    });

    it('should answer not found for a customer of another store', async () => {
      mockQueries.findCustomerById.mockResolvedValue(null);
      await expect(
        service.listSales(storeId, { customer_id: '11111111-1111-4111-8111-111111111111' })
      ).rejects.toThrow('Customer not found');
      expect(mockQueries.findAllByStore).not.toHaveBeenCalled();
    });
  });

  describe('updateSale', () => {
    it('should set paid_at when payment becomes paid', async () => {
      mockQueries.findSaleById.mockResolvedValue(savedSale);
      mockQueries.updateSale.mockResolvedValue({ ...savedSale, payment_status: 'paid' });

      await service.updateSale(saleId, storeId, { payment_status: 'paid' });

      expect(mockQueries.updateSale).toHaveBeenCalledWith(
        saleId,
        storeId,
        expect.objectContaining({ payment_status: 'paid', paid_at: expect.any(Date) })
      );
      expect(mockDispatcher.enqueue).toHaveBeenCalledWith(storeId, 'order.updated', expect.anything());
    });

    it('should route status=cancelled through cancelSale (restoring stock)', async () => {
      mockQueries.findSaleById
        .mockResolvedValueOnce(savedSale)
        .mockResolvedValueOnce(savedSale)
        .mockResolvedValueOnce({ ...savedSale, status: 'cancelled' });

      const result = await service.updateSale(saleId, storeId, { status: 'cancelled' });

      expect(mockQueries.cancelSale).toHaveBeenCalled();
      expect(mockQueries.updateSale).not.toHaveBeenCalled();
      expect(result.status).toBe('cancelled');
    });

    it('should not move a delivered sale back to another status (it would allow a cancel that returns stock)', async () => {
      mockQueries.findSaleById.mockResolvedValue({ ...savedSale, status: 'delivered' });
      for (const status of ['pending', 'preparing', 'ready'] as const) {
        await expect(service.updateSale(saleId, storeId, { status })).rejects.toThrow('Delivered sales cannot change status');
      }
      expect(mockQueries.updateSale).not.toHaveBeenCalled();
    });

    it('still lets a delivered sale be edited in other fields, or saved with the same status', async () => {
      mockQueries.findSaleById.mockResolvedValue({ ...savedSale, status: 'delivered' });
      mockQueries.updateSale.mockResolvedValue({ ...savedSale, status: 'delivered', payment_status: 'paid' });
      await service.updateSale(saleId, storeId, { payment_status: 'paid', status: 'delivered' });
      expect(mockQueries.updateSale).toHaveBeenCalled();
    });

    it('should not change a cancelled sale', async () => {
      mockQueries.findSaleById.mockResolvedValue({ ...savedSale, status: 'cancelled' });
      await expect(service.updateSale(saleId, storeId, { notes: 'x' })).rejects.toThrow('Cancelled sales');
    });

    it('should throw if sale not found', async () => {
      mockQueries.findSaleById.mockResolvedValue(null);
      await expect(service.updateSale('x', storeId, {})).rejects.toThrow('Sale not found');
    });
  });

  describe('cancelSale', () => {
    it('should give item quantities back to stock', async () => {
      mockQueries.findSaleById
        .mockResolvedValueOnce(savedSale)
        .mockResolvedValueOnce({ ...savedSale, status: 'cancelled' });

      const result = await service.cancelSale(saleId, storeId);

      expect(mockQueries.cancelSale).toHaveBeenCalledWith(saleId, storeId, [{ product_id: 'prod-1', quantity: 2 }]);
      expect(result.status).toBe('cancelled');
      expect(mockDispatcher.enqueue).toHaveBeenCalledWith(storeId, 'order.cancelled', expect.objectContaining({ id: saleId }));
    });

    it('should not give anything back to stock when the sale was imported as history', async () => {
      const imported = { ...savedSale, status: 'pending', import_batch_id: '11111111-1111-1111-1111-111111111111' };
      mockQueries.findSaleById.mockResolvedValueOnce(imported).mockResolvedValueOnce({ ...imported, status: 'cancelled' });

      await service.cancelSale(saleId, storeId);

      expect(mockQueries.cancelSale).toHaveBeenCalledWith(saleId, storeId, []);
    });

    it('should refuse to cancel twice', async () => {
      mockQueries.findSaleById.mockResolvedValue({ ...savedSale, status: 'cancelled' });
      await expect(service.cancelSale(saleId, storeId)).rejects.toThrow('already cancelled');
      expect(mockQueries.cancelSale).not.toHaveBeenCalled();
    });

    it('should refuse to cancel a delivered sale', async () => {
      mockQueries.findSaleById.mockResolvedValue({ ...savedSale, status: 'delivered' });
      await expect(service.cancelSale(saleId, storeId)).rejects.toThrow('Delivered');
    });

    it('should throw if sale not found', async () => {
      mockQueries.findSaleById.mockResolvedValue(null);
      await expect(service.cancelSale('x', storeId)).rejects.toThrow('Sale not found');
    });
  });
});

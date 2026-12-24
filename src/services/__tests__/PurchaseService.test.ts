import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PurchaseService } from '../PurchaseService.js';

vi.mock('../../database/connection.js', () => ({ createDataSource: vi.fn() }));
import { createDataSource } from '../../database/connection.js';

describe('PurchaseService', () => {
  let service: PurchaseService;
  let mockQueries: any;

  const mockStoreId = 'store-123';
  const mockPurchaseId = 'purchase-456';
  const mockSupplierId = 'supplier-789';

  const mockItem = {
    id: 'item-1',
    purchase_id: mockPurchaseId,
    supply_id: 'supply-1',
    quantity: 10,
    unit_price: 5.5,
    total_price: 55,
    batch_number: 'LOT001',
    expiry_date: new Date('2027-01-01'),
  };

  const mockPurchase = {
    id: mockPurchaseId,
    store_id: mockStoreId,
    supplier_id: mockSupplierId,
    purchase_date: new Date('2026-01-15'),
    total_amount: 55,
    paid_amount: 0,
    payment_status: 'pending',
    payment_method: 'pix',
    items: [mockItem],
    created_at: new Date(),
    updated_at: new Date(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    service = new PurchaseService();
    mockQueries = {
      findSupplierById: vi.fn().mockResolvedValue({ id: mockSupplierId, store_id: mockStoreId }),
      countSuppliesInStore: vi.fn(async (ids: string[]) => ids.length),
      createPurchaseWithItems: vi.fn().mockResolvedValue(mockPurchaseId),
      findPurchaseById: vi.fn(),
      findAllByStore: vi.fn(),
      findSupplierNames: vi.fn().mockResolvedValue(new Map()),
      updatePurchase: vi.fn(),
      deletePurchaseAndRevertStock: vi.fn(),
      findInstallments: vi.fn().mockResolvedValue([{ id: 'inst-1', number: 1, due_date: '2026-01-15', amount: '55.00', paid_at: null }]),
      countInstallments: vi.fn().mockResolvedValue(new Map([[mockPurchaseId, { count: 3, paid: 1 }]])),
      setInstallmentsPaid: vi.fn().mockResolvedValue(1),
    };
  });

  describe('createPurchase', () => {
    it('should create purchase with items, calculate total and add supply stock in one call', async () => {
      mockQueries.findPurchaseById.mockResolvedValue(mockPurchase);
      (service as any).queries = mockQueries;

      const result = await service.createPurchase(mockStoreId, {
        supplier_id: mockSupplierId,
        purchase_date: '2026-01-15',
        payment_method: 'pix',
        items: [{ supply_id: 'supply-1', quantity: 10, unit_price: 5.5 }],
      });

      expect(result.total_amount).toBe(55);
      expect(result.payment_status).toBe('pending');
      expect(result.items).toHaveLength(1);
      expect(mockQueries.createPurchaseWithItems).toHaveBeenCalledWith(
        expect.objectContaining({
          store_id: mockStoreId,
          supplier_id: mockSupplierId,
          total_amount: 55,
        }),
        [expect.objectContaining({ supply_id: 'supply-1', quantity: 10, unit_price: 5.5, total_price: 55 })],
        [{ number: 1, due_date: '2026-01-15', amount: 55, paid_at: null }]
      );
      expect(result.installments).toEqual([{ id: 'inst-1', number: 1, due_date: '2026-01-15', amount: 55, paid_at: null }]);
    });

    it('splits into monthly installments with the total to pay, all paid when the purchase is born paid', async () => {
      mockQueries.findPurchaseById.mockResolvedValue(mockPurchase);
      (service as any).queries = mockQueries;

      await service.createPurchase(mockStoreId, {
        supplier_id: mockSupplierId,
        purchase_date: '2026-01-15',
        payment_status: 'paid',
        items: [{ supply_id: 'supply-1', quantity: 10, unit_price: 5.5 }],
        installments: { count: 3, first_due_date: '31/01/2026', total_amount: 100 },
      });

      expect(mockQueries.createPurchaseWithItems.mock.calls[0][2]).toEqual([
        { number: 1, due_date: '2026-01-31', amount: 33.34, paid_at: '2026-01-15' },
        { number: 2, due_date: '2026-02-28', amount: 33.33, paid_at: '2026-01-15' },
        { number: 3, due_date: '2026-03-31', amount: 33.33, paid_at: '2026-01-15' },
      ]);
    });

    it.each([
      [{ count: 0, first_due_date: '2026-02-01' }, 'installments.count must be a whole number from 1 to 24'],
      [{ count: 25, first_due_date: '2026-02-01' }, 'installments.count must be a whole number from 1 to 24'],
      [{ count: 2.5, first_due_date: '2026-02-01' }, 'installments.count must be a whole number from 1 to 24'],
      [{ count: 2, first_due_date: 'amanhã' }, 'installments.first_due_date must be a date'],
      [{ count: 2, first_due_date: '2026-02-01', total_amount: -1 }, 'installments.total_amount must be a number'],
      [{ count: 2, first_due_date: '2026-02-01', total_amount: 10.005 }, 'installments.total_amount must be a number'],
    ])('rejects invalid installments %j', async (installments, message) => {
      (service as any).queries = mockQueries;
      await expect(
        service.createPurchase(mockStoreId, {
          supplier_id: mockSupplierId,
          purchase_date: '2026-01-15',
          items: [{ supply_id: 'supply-1', quantity: 1, unit_price: 1 }],
          installments: installments as any,
        })
      ).rejects.toThrow(message);
      expect(mockQueries.createPurchaseWithItems).not.toHaveBeenCalled();
    });

    it('should throw if no items provided', async () => {
      (service as any).queries = mockQueries;

      await expect(
        service.createPurchase(mockStoreId, {
          supplier_id: mockSupplierId,
          purchase_date: '2026-01-15',
          items: [],
        })
      ).rejects.toThrow('Purchase must have at least one item');
    });

    it('should calculate total from multiple items', async () => {
      mockQueries.findPurchaseById.mockResolvedValue({ ...mockPurchase, total_amount: 150 });
      (service as any).queries = mockQueries;

      await service.createPurchase(mockStoreId, {
        supplier_id: mockSupplierId,
        purchase_date: '2026-01-15',
        items: [
          { supply_id: 'supply-1', quantity: 10, unit_price: 5 },
          { supply_id: 'supply-2', quantity: 20, unit_price: 5 },
        ],
      });

      expect(mockQueries.createPurchaseWithItems).toHaveBeenCalledWith(
        expect.objectContaining({ total_amount: 150 }),
        expect.any(Array),
        [expect.objectContaining({ amount: 150 })]
      );
    });

    it('should reject a supplier from another store', async () => {
      mockQueries.findSupplierById.mockResolvedValue(null);
      (service as any).queries = mockQueries;

      await expect(
        service.createPurchase(mockStoreId, {
          supplier_id: 'foreign',
          purchase_date: '2026-01-15',
          items: [{ supply_id: 'supply-1', quantity: 1, unit_price: 1 }],
        })
      ).rejects.toThrow('Supplier not found');
      expect(mockQueries.createPurchaseWithItems).not.toHaveBeenCalled();
    });

    it('should reject supplies that do not belong to the store', async () => {
      mockQueries.countSuppliesInStore.mockResolvedValue(1);
      (service as any).queries = mockQueries;

      await expect(
        service.createPurchase(mockStoreId, {
          supplier_id: mockSupplierId,
          purchase_date: '2026-01-15',
          items: [
            { supply_id: 'supply-1', quantity: 1, unit_price: 1 },
            { supply_id: 'foreign-supply', quantity: 1, unit_price: 1 },
          ],
        })
      ).rejects.toThrow('Supply not found');
      expect(mockQueries.createPurchaseWithItems).not.toHaveBeenCalled();
    });

    it('should count a repeated supply only once when validating', async () => {
      mockQueries.findPurchaseById.mockResolvedValue(mockPurchase);
      (service as any).queries = mockQueries;

      await service.createPurchase(mockStoreId, {
        supplier_id: mockSupplierId,
        purchase_date: '2026-01-15',
        items: [
          { supply_id: 'supply-1', quantity: 1, unit_price: 1 },
          { supply_id: 'supply-1', quantity: 2, unit_price: 1 },
        ],
      });

      expect(mockQueries.countSuppliesInStore).toHaveBeenCalledWith(['supply-1'], mockStoreId);
    });

    it('should reject non-positive quantities and negative prices', async () => {
      (service as any).queries = mockQueries;

      await expect(
        service.createPurchase(mockStoreId, {
          supplier_id: mockSupplierId,
          purchase_date: '2026-01-15',
          items: [{ supply_id: 'supply-1', quantity: 0, unit_price: 1 }],
        })
      ).rejects.toThrow('greater than zero');
      await expect(
        service.createPurchase(mockStoreId, {
          supplier_id: mockSupplierId,
          purchase_date: '2026-01-15',
          items: [{ supply_id: 'supply-1', quantity: 1, unit_price: -1 }],
        })
      ).rejects.toThrow('negative');
    });
  });

  describe('getPurchase', () => {
    it('should return purchase with items, each with the supply name and unit', async () => {
      mockQueries.findPurchaseById.mockResolvedValue(mockPurchase);
      (service as any).queries = mockQueries;
      const supplyId = mockPurchase.items[0].supply_id;
      const query = vi.fn().mockResolvedValue([{ id: supplyId, name: 'Farinha', unit_measure: 'kg' }]);
      vi.mocked(createDataSource).mockResolvedValue({ query } as any);

      const result = await service.getPurchase(mockPurchaseId, mockStoreId);

      expect(result.id).toBe(mockPurchaseId);
      expect(result.items).toHaveLength(1);
      expect(result.items![0]).toMatchObject({ supply_name: 'Farinha', unit_measure: 'kg' });
      expect(query.mock.calls[0][1]).toEqual([mockStoreId, [supplyId]]);
      expect(result.total_amount).toBe(55);
    });

    it('should throw if purchase not found', async () => {
      mockQueries.findPurchaseById.mockResolvedValue(null);
      (service as any).queries = mockQueries;

      await expect(service.getPurchase(mockPurchaseId, mockStoreId)).rejects.toThrow('Purchase not found');
    });
  });

  describe('listPurchases', () => {
    it('should list purchases with pagination', async () => {
      mockQueries.findAllByStore.mockResolvedValue([[mockPurchase], 1]);
      (service as any).queries = mockQueries;

      const result = await service.listPurchases(mockStoreId, { page: 1, limit: 10 });

      expect(result.data).toHaveLength(1);
      expect(result.data[0]).toMatchObject({ installments_count: 3, paid_installments: 1 });
      expect(result.pagination.total).toBe(1);
    });

    it('should calculate correct skip', async () => {
      mockQueries.findAllByStore.mockResolvedValue([[], 0]);
      (service as any).queries = mockQueries;

      await service.listPurchases(mockStoreId, { page: 2, limit: 10 });

      expect(mockQueries.findAllByStore).toHaveBeenCalledWith(mockStoreId, 10, 10, undefined);
    });
  });

  describe('updatePurchase', () => {
    it('should update payment status successfully', async () => {
      const updated = { ...mockPurchase, payment_status: 'paid', paid_amount: 55 };
      mockQueries.findPurchaseById
        .mockResolvedValueOnce(mockPurchase)
        .mockResolvedValueOnce(updated);
      mockQueries.updatePurchase.mockResolvedValue(updated);
      (service as any).queries = mockQueries;

      const result = await service.updatePurchase(mockPurchaseId, mockStoreId, {
        payment_status: 'paid',
        paid_amount: 55,
      });

      expect(result.payment_status).toBe('paid');
      expect(result.paid_amount).toBe(55);
      // paid_amount from the body is ignored; paying pays every open installment
      expect(mockQueries.updatePurchase.mock.calls[0][2]).not.toHaveProperty('paid_amount');
      expect(mockQueries.setInstallmentsPaid).toHaveBeenCalledWith(mockStoreId, mockPurchaseId, expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
    });

    it('pays on payment_date, reopens on pending, and rejects statuses that do not follow the installments', async () => {
      mockQueries.findPurchaseById.mockResolvedValue(mockPurchase);
      (service as any).queries = mockQueries;

      await service.updatePurchase(mockPurchaseId, mockStoreId, { payment_status: 'paid', payment_date: '2026-01-20' });
      expect(mockQueries.setInstallmentsPaid).toHaveBeenLastCalledWith(mockStoreId, mockPurchaseId, '2026-01-20');
      await service.updatePurchase(mockPurchaseId, mockStoreId, { payment_status: 'pending' });
      expect(mockQueries.setInstallmentsPaid).toHaveBeenLastCalledWith(mockStoreId, mockPurchaseId, null);
      await service.updatePurchase(mockPurchaseId, mockStoreId, { notes: 'x' });
      expect(mockQueries.setInstallmentsPaid).toHaveBeenCalledTimes(2);
      await expect(service.updatePurchase(mockPurchaseId, mockStoreId, { payment_status: 'partial' })).rejects.toThrow('payment_status must be paid or pending');
    });

    it('should throw if purchase not found on update', async () => {
      mockQueries.findPurchaseById.mockResolvedValue(null);
      (service as any).queries = mockQueries;

      await expect(
        service.updatePurchase(mockPurchaseId, mockStoreId, { payment_status: 'paid' })
      ).rejects.toThrow('Purchase not found');
    });
  });

  describe('updateInstallment', () => {
    const pid = '11111111-1111-4111-8111-111111111111';
    const iid = '22222222-2222-4222-8222-222222222222';

    it('pays one installment (default today) or opens it again', async () => {
      mockQueries.findInstallments.mockResolvedValue([{ id: iid, number: 1, due_date: '2026-01-15', amount: '10.00', paid_at: '2026-01-16' }]);
      (service as any).queries = mockQueries;

      const r = await service.updateInstallment(pid, iid, mockStoreId, { paid: true, paid_at: '16/01/2026' });
      expect(mockQueries.setInstallmentsPaid).toHaveBeenLastCalledWith(mockStoreId, pid, '2026-01-16', iid);
      expect(r).toEqual({ id: iid, number: 1, due_date: '2026-01-15', amount: 10, paid_at: '2026-01-16' });

      await service.updateInstallment(pid, iid, mockStoreId, { paid: true });
      expect(mockQueries.setInstallmentsPaid.mock.lastCall[2]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      await service.updateInstallment(pid, iid, mockStoreId, { paid: false, paid_at: '2026-01-16' });
      expect(mockQueries.setInstallmentsPaid).toHaveBeenLastCalledWith(mockStoreId, pid, null, iid);
    });

    it('answers not found for another store or a bad id, and validates the body', async () => {
      (service as any).queries = mockQueries;
      mockQueries.setInstallmentsPaid.mockResolvedValue(0);
      await expect(service.updateInstallment(pid, iid, mockStoreId, { paid: true })).rejects.toThrow('Installment not found');
      await expect(service.updateInstallment(pid, 'x', mockStoreId, { paid: true })).rejects.toThrow('Installment not found');
      await expect(service.updateInstallment(pid, iid, mockStoreId, {} as any)).rejects.toThrow('paid must be true or false');
      await expect(service.updateInstallment(pid, iid, mockStoreId, { paid: true, paid_at: 'ontem' })).rejects.toThrow('paid_at must be a date');
    });
  });

  describe('deletePurchase', () => {
    it('should delete purchase successfully', async () => {
      mockQueries.findPurchaseById.mockResolvedValue(mockPurchase);
      mockQueries.deletePurchaseAndRevertStock.mockResolvedValue(true);
      (service as any).queries = mockQueries;

      await service.deletePurchase(mockPurchaseId, mockStoreId);

      expect(mockQueries.deletePurchaseAndRevertStock).toHaveBeenCalledWith(
        mockPurchaseId,
        mockStoreId,
        [{ supply_id: 'supply-1', quantity: 10 }]
      );
    });

    it('should throw if purchase not found on delete', async () => {
      mockQueries.findPurchaseById.mockResolvedValue(null);
      (service as any).queries = mockQueries;

      await expect(service.deletePurchase(mockPurchaseId, mockStoreId)).rejects.toThrow('Purchase not found');
    });
  });
});

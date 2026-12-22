import { describe, it, expect, vi, beforeEach } from 'vitest';
import { StoreController } from '../StoreController.js';

vi.mock('../../services/StoreService.js');
vi.mock('../../services/AuthService.js');
vi.mock('../../middleware/audit.js', () => ({ recordAudit: vi.fn() }));

describe('StoreController', () => {
  let controller: StoreController;
  let mockService: any;
  let res: any;

  beforeEach(() => {
    vi.clearAllMocks();
    mockService = { getStoreById: vi.fn(), updateStore: vi.fn(), deactivateStore: vi.fn(), softDeleteStore: vi.fn() };
    controller = new StoreController();
    (controller as any).storeService = mockService;
    res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
  });

  it('getMyStore returns only the store of the logged user, in the paginated shape', async () => {
    mockService.getStoreById.mockResolvedValue({ id: 'store-1', name: 'Mine' });

    await controller.getMyStore({ user: { store_id: 'store-1' } } as any, res);

    expect(mockService.getStoreById).toHaveBeenCalledWith('store-1');
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: {
        data: [{ id: 'store-1', name: 'Mine' }],
        pagination: { page: 1, limit: 1, total: 1, total_pages: 1 },
      },
    });
  });

  it('should have no public listing or creation left', () => {
    expect((controller as any).getAllStores).toBeUndefined();
    expect((controller as any).createStore).toBeUndefined();
  });

  describe('support access', () => {
    let auth: any;
    beforeEach(() => {
      auth = { enterStore: vi.fn(), exitStore: vi.fn() };
      (controller as any).authService = auth;
    });

    it('enter answers the login shape; a missing store is 404', async () => {
      auth.enterStore.mockResolvedValue({ access_token: 't', user: { id: 'u1', acting_as: { store_id: 'b' } } });
      await controller.enterStore({ user: { id: 'u1' }, params: { id: 'b' } } as any, res);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true, data: { access_token: 't', user: expect.any(Object) } }));

      auth.enterStore.mockRejectedValue(new Error('Store not found'));
      await controller.enterStore({ user: { id: 'u1' }, params: { id: 'x' } } as any, res);
      expect(res.status).toHaveBeenCalledWith(404);
    });

    it('exit without being inside another store is 400', async () => {
      auth.exitStore.mockRejectedValue(new Error('Not inside another store'));
      await controller.exitStore({ user: { id: 'u1' } } as any, res);
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('inside another store, the admin still cannot deactivate or delete the own (home) store', async () => {
      const req: any = { params: { id: 'home' }, user: { store_id: 'b', acting_as: { home_store_id: 'home' } } };
      await controller.deactivateStore(req, res);
      await controller.deleteStore(req, res);
      expect(mockService.deactivateStore).not.toHaveBeenCalled();
      expect(mockService.softDeleteStore).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
    });
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import bcrypt from 'bcryptjs';
import { AuthService } from '../AuthService.js';

vi.mock('../../database/connection.js', () => ({ createDataSource: vi.fn() }));

const VALID_CNPJ = '11.222.333/0001-81';

describe('AuthService', () => {
  let service: AuthService;
  let users: any;
  let stores: any;

  const register = (over: any = {}) =>
    service.register({
      store_name: 'Loja',
      store_email: 'loja@x.co',
      store_document: VALID_CNPJ,
      admin_email: 'dono@x.co',
      admin_password: 'longenough',
      admin_first_name: 'Dono',
      admin_last_name: 'Da Loja',
      ...over,
    });

  beforeEach(() => {
    vi.clearAllMocks();
    service = new AuthService();
    users = {
      getUserByEmail: vi.fn().mockResolvedValue(null),
      createUser: vi.fn().mockResolvedValue({ id: 'u1', email: 'dono@x.co', role: 'admin', is_platform_admin: false }),
      verifyPassword: vi.fn((p: string, h: string) => bcrypt.compare(p, h)),
    };
    stores = {
      createStore: vi.fn().mockResolvedValue({ id: 'store-1' }),
      hardDeleteStore: vi.fn(),
    };
    (service as any).userService = users;
    (service as any).storeService = stores;
  });

  describe('register (store signup by CNPJ)', () => {
    it('should store the CNPJ as digits only and create a plain store admin', async () => {
      const result = await register();
      expect(stores.createStore).toHaveBeenCalledWith(expect.objectContaining({ document: '11222333000181' }));
      expect(users.createUser).toHaveBeenCalledWith('store-1', expect.objectContaining({ role: 'admin' }));
      expect(result.user.is_platform_admin).toBe(false);
      expect(result.access_token).toBeTruthy();
    });

    it('should reject an invalid CNPJ before touching the database', async () => {
      await expect(register({ store_document: '11.222.333/0001-82' })).rejects.toThrow('valid CNPJ');
      await expect(register({ store_document: '12345678901' })).rejects.toThrow('valid CNPJ');
      expect(stores.createStore).not.toHaveBeenCalled();
    });

    it('should reject invalid emails', async () => {
      await expect(register({ admin_email: 'nope' })).rejects.toThrow('admin_email');
      await expect(register({ store_email: 'nope' })).rejects.toThrow('store_email');
    });

    it('should not create the store when the admin email is already taken', async () => {
      users.getUserByEmail.mockResolvedValue({ id: 'someone' });
      await expect(register()).rejects.toThrow('already exists');
      expect(stores.createStore).not.toHaveBeenCalled();
    });

    it('should undo the store when creating the admin fails, so the owner can retry', async () => {
      users.createUser.mockRejectedValue(new Error('Password must have at least 8 characters'));
      await expect(register()).rejects.toThrow('Password');
      expect(stores.hardDeleteStore).toHaveBeenCalledWith('store-1');
    });
  });

  describe('login', () => {
    const hash = bcrypt.hashSync('rightpassword', 4);
    const user = { id: 'u1', email: 'a@b.co', store_id: 's1', role: 'admin', active: true, password_hash: hash, is_platform_admin: false };

    it('should give the same error for unknown email and wrong password', async () => {
      users.getUserByEmail.mockResolvedValue(null);
      const unknown = await service.login({ email: 'ghost@x.co', password: 'whatever' }).catch((e) => e.message);

      users.getUserByEmail.mockResolvedValue(user);
      const wrong = await service.login({ email: 'a@b.co', password: 'wrongpassword' }).catch((e) => e.message);

      expect(unknown).toBe('Invalid credentials');
      expect(wrong).toBe('Invalid credentials');
    });

    it('should only reveal that the account is inactive after a correct password', async () => {
      users.getUserByEmail.mockResolvedValue({ ...user, active: false });
      expect(await service.login({ email: 'a@b.co', password: 'wrongpassword' }).catch((e) => e.message)).toBe('Invalid credentials');
      expect(await service.login({ email: 'a@b.co', password: 'rightpassword' }).catch((e) => e.message)).toBe('User account is inactive');
    });

    it('should log in with the right password', async () => {
      users.getUserByEmail.mockResolvedValue(user);
      const result = await service.login({ email: 'a@b.co', password: 'rightpassword' });
      expect(result.user.email).toBe('a@b.co');
      expect(service.verifyToken(result.access_token)).toMatchObject({ id: 'u1', store_id: 's1', role: 'admin' });
    });
  });

  describe('support access (enter / exit a store)', () => {
    const STORE_B = '11111111-1111-4111-8111-111111111111';
    const admin = { id: 'u1', email: 'plataforma@x.co', store_id: 'home', role: 'staff', active: true, is_platform_admin: true };

    beforeEach(() => {
      users.findUserById = vi.fn().mockResolvedValue(admin);
      stores.getStoreById = vi.fn().mockResolvedValue({ id: STORE_B, name: 'Loja Beta' });
    });

    it('enter: a 2 h admin token for the target store, with acting_as in the token and in the user', async () => {
      const r = await service.enterStore({ id: 'u1', store_id: 'home' }, STORE_B);
      const acting_as = { home_store_id: 'home', store_id: STORE_B, store_name: 'Loja Beta' };
      expect(r.user).toMatchObject({ id: 'u1', role: 'admin', is_platform_admin: true, acting_as });
      const token = service.verifyToken(r.access_token);
      expect(token).toMatchObject({ id: 'u1', email: 'plataforma@x.co', store_id: STORE_B, role: 'admin', acting_as });
      expect(token.exp - token.iat).toBe(2 * 3600);
    });

    it('enter: keeps the original home store when switching from inside another store', async () => {
      const r = await service.enterStore({ id: 'u1', store_id: 'other', acting_as: { home_store_id: 'home' } }, STORE_B);
      expect(r.user.acting_as!.home_store_id).toBe('home');
    });

    it('enter: an invalid id or a missing store is "Store not found"', async () => {
      await expect(service.enterStore({ id: 'u1' }, 'not-a-uuid')).rejects.toThrow('Store not found');
      expect(stores.getStoreById).not.toHaveBeenCalled();
      stores.getStoreById.mockRejectedValue(new Error('Store not found'));
      await expect(service.enterStore({ id: 'u1' }, STORE_B)).rejects.toThrow('Store not found');
    });

    it('exit: a normal 24 h token of the own store, with store and role read from the database', async () => {
      const r = await service.exitStore({ id: 'u1', store_id: STORE_B, role: 'admin', acting_as: { home_store_id: 'home' } });
      expect(r.user.acting_as).toBeUndefined();
      expect(r.user.role).toBe('staff');
      const token = service.verifyToken(r.access_token);
      expect(token).toMatchObject({ id: 'u1', store_id: 'home', role: 'staff' });
      expect(token.acting_as).toBeUndefined();
      expect(token.exp - token.iat).toBe(24 * 3600);
    });

    it('exit: refuses a token that is not inside another store, and an inactive user', async () => {
      await expect(service.exitStore({ id: 'u1', store_id: 'home' })).rejects.toThrow('Not inside another store');
      users.findUserById.mockResolvedValue({ ...admin, active: false });
      await expect(service.exitStore({ id: 'u1', acting_as: {} })).rejects.toThrow('inactive');
    });
  });

  it('should refuse to start in production without JWT_SECRET', () => {
    const { JWT_SECRET, NODE_ENV } = process.env;
    delete process.env.JWT_SECRET;
    process.env.NODE_ENV = 'production';
    try {
      expect(() => new AuthService()).toThrow('JWT_SECRET is required');
    } finally {
      if (JWT_SECRET !== undefined) process.env.JWT_SECRET = JWT_SECRET;
      process.env.NODE_ENV = NODE_ENV;
    }
  });
});

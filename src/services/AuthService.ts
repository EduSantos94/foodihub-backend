import jwt from 'jsonwebtoken';
import { UserService } from './UserService.js';
import { StoreService } from './StoreService.js';
import bcrypt from 'bcryptjs';
import { LoginRequest, RegisterRequest, LoginResponse, ActingAs } from '../types/index.js';
import { UserModel } from '../database/models/UserModel.js';
import { cleanCnpj, isValidCnpj } from '../utils/cnpj.js';
import { isUuid } from '../utils/uuid.js';

// Compared against when the email is unknown, so "no such user" takes as long as "wrong password"
const DUMMY_HASH = bcrypt.hashSync('foodihub-dummy-password', 10);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class AuthService {
  private userService: UserService;
  private storeService: StoreService;
  private jwtSecret: string;

  constructor() {
    this.userService = new UserService();
    this.storeService = new StoreService();
    const secret = process.env.JWT_SECRET;
    if (!secret && process.env.NODE_ENV === 'production') {
      throw new Error('JWT_SECRET is required in production');
    }
    this.jwtSecret = secret || 'supersecret';
  }

  async login(data: LoginRequest): Promise<LoginResponse> {
    const user = await this.userService.getUserByEmail(String(data.email));

    // Same answer and same cost whether the email exists or the password is wrong
    const passwordMatch = await this.userService.verifyPassword(
      String(data.password),
      user?.password_hash ?? DUMMY_HASH
    );

    if (!user || !passwordMatch) {
      throw new Error('Invalid credentials');
    }

    // Only someone who proved the password learns that the account is inactive
    if (!user.active) {
      throw new Error('User account is inactive');
    }

    return this.session(user);
  }

  /**
   * Support access: a platform administrator (checked by the route) acts as admin of another store for 2 h.
   * Entering from inside another store keeps the original home store.
   */
  async enterStore(actor: Record<string, any>, storeId: string): Promise<LoginResponse> {
    if (!isUuid(storeId)) throw new Error('Store not found');
    const store = await this.storeService.getStoreById(storeId);
    const user = await this.activeUser(actor.id);
    const acting_as: ActingAs = {
      home_store_id: actor.acting_as?.home_store_id ?? user.store_id,
      store_id: store.id,
      store_name: store.name,
    };
    return this.session(user, { store_id: store.id, role: 'admin', acting_as }, '2h');
  }

  /** Back to the user's own store, with the store and role read from the database. */
  async exitStore(actor: Record<string, any>): Promise<LoginResponse> {
    if (!actor.acting_as) throw new Error('Not inside another store');
    return this.session(await this.activeUser(actor.id));
  }

  private async activeUser(id: string): Promise<UserModel> {
    const user = await this.userService.findUserById(id);
    if (!user?.active) throw new Error('User account is inactive');
    return user;
  }

  /** The token and the user, as login answers them; `over` changes the store and role for support access. */
  private session(
    user: UserModel,
    over: { store_id?: string; role?: string; acting_as?: ActingAs } = {},
    expiresIn = '24h'
  ): LoginResponse {
    const { store_id = user.store_id, role = user.role, acting_as } = over;
    return {
      access_token: this.generateToken({ id: user.id, email: user.email, store_id, role, ...(acting_as && { acting_as }) }, expiresIn),
      user: {
        id: user.id,
        email: user.email,
        first_name: user.first_name,
        last_name: user.last_name,
        phone: user.phone,
        role,
        active: user.active,
        is_platform_admin: user.is_platform_admin === true,
        created_at: user.created_at,
        updated_at: user.updated_at,
        ...(acting_as && { acting_as }),
      },
    };
  }

  async register(data: RegisterRequest): Promise<LoginResponse> {
    // A store is identified by its CNPJ (stored as digits only)
    if (!isValidCnpj(String(data.store_document))) {
      throw new Error('store_document must be a valid CNPJ');
    }
    const document = cleanCnpj(String(data.store_document));

    if (!EMAIL_RE.test(String(data.store_email))) throw new Error('store_email must be a valid email');
    if (!EMAIL_RE.test(String(data.admin_email))) throw new Error('admin_email must be a valid email');

    // Fail before creating anything, so a taken email does not leave an orphan store behind
    if (await this.userService.getUserByEmail(data.admin_email)) {
      throw new Error('User with this email already exists');
    }

    // Criar loja
    const store = await this.storeService.createStore({
      name: data.store_name,
      email: data.store_email,
      document,
    });

    // Criar usuário admin (always a plain store admin: never a platform admin)
    let user;
    try {
      user = await this.userService.createUser(store.id, {
        email: data.admin_email,
        password: data.admin_password,
        first_name: data.admin_first_name,
        last_name: data.admin_last_name,
        role: 'admin',
      });
    } catch (error) {
      // Undo the store so the owner can fix the problem (weak password, race on the email) and retry
      await this.storeService.hardDeleteStore(store.id);
      throw error;
    }

    const token = this.generateToken({
      id: user.id,
      email: user.email,
      store_id: store.id,
      role: user.role,
    });

    return {
      access_token: token,
      user,
    };
  }

  verifyToken(token: string): Record<string, any> {
    try {
      return jwt.verify(token, this.jwtSecret) as Record<string, any>;
    } catch (error) {
      throw new Error('Invalid token');
    }
  }

  private generateToken(payload: Record<string, any>, expiresIn = '24h'): string {
    return jwt.sign(payload, this.jwtSecret, { expiresIn });
  }
}

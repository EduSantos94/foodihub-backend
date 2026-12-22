import { normalizeBrazilianFields } from '../utils/brazil.js';
import { applySearch } from '../utils/search.js';
import { Repository } from 'typeorm';
import bcrypt from 'bcryptjs';
import { createDataSource } from '../database/connection.js';
import { UserModel, UserRole } from '../database/models/UserModel.js';
import {
  CreateUserRequest,
  UpdateUserRequest,
  ChangePasswordRequest,
  UserResponse,
  PaginatedResponse,
  PaginationQuery,
} from '../types/index.js';

export const MIN_PASSWORD_LENGTH = 8;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class UserService {
  private userRepository?: Repository<UserModel>;

  private async ensureRepository() {
    if (!this.userRepository) {
      const dataSource = await createDataSource();
      this.userRepository = dataSource.getRepository(UserModel);
    }
  }

  async createUser(
    storeId: string,
    data: CreateUserRequest
  ): Promise<UserResponse> {
    await this.ensureRepository();

    if (!data.email || !EMAIL_RE.test(data.email)) throw new Error('A valid email is required');
    if (!data.password || data.password.length < MIN_PASSWORD_LENGTH) {
      throw new Error(`Password must have at least ${MIN_PASSWORD_LENGTH} characters`);
    }
    if (!data.first_name) throw new Error('first_name is required');
    if (data.role !== undefined && !Object.values(UserRole).includes(data.role as UserRole)) {
      throw new Error(`role must be one of: ${Object.values(UserRole).join(', ')}`);
    }

    const existingUser = await this.userRepository!.findOne({
      where: { email: data.email },
    });

    if (existingUser) {
      throw new Error('User with this email already exists');
    }

    const hashedPassword = await this.hashPassword(data.password);

    const user = this.userRepository!.create({
      store_id: storeId,
      email: data.email,
      password_hash: hashedPassword,
      first_name: data.first_name,
      last_name: data.last_name,
      phone: normalizeBrazilianFields({ phone: data.phone }).phone,
      role: (data.role || UserRole.STAFF) as UserRole,
      active: true,
    });

    const savedUser = await this.userRepository!.save(user);
    return this.mapToResponse(savedUser);
  }

  /** Only finds users of the given store: another tenant's user is "not found". */
  async getUserById(id: string, storeId: string): Promise<UserResponse> {
    await this.ensureRepository();
    const user = await this.userRepository!.findOne({
      where: { id, store_id: storeId },
    });

    if (!user) {
      throw new Error('User not found');
    }

    return this.mapToResponse(user);
  }

  async getUserByEmail(email: string): Promise<UserModel | null> {
    await this.ensureRepository();
    return this.userRepository!.findOne({
      where: { email },
    });
  }

  /** Any store: only for the logged user's own record (support access). */
  async findUserById(id: string): Promise<UserModel | null> {
    await this.ensureRepository();
    return this.userRepository!.findOne({ where: { id } });
  }

  async updateUser(
    id: string,
    storeId: string,
    data: UpdateUserRequest
  ): Promise<UserResponse> {
    await this.ensureRepository();
    const user = await this.userRepository!.findOne({
      where: { id, store_id: storeId },
    });

    if (!user) {
      throw new Error('User not found');
    }

    Object.assign(user, {
      first_name: data.first_name || user.first_name,
      last_name: data.last_name || user.last_name,
      phone: normalizeBrazilianFields({ phone: data.phone }).phone || user.phone,
      active: data.active !== undefined ? data.active : user.active,
    });

    user.updated_at = new Date();
    const updatedUser = await this.userRepository!.save(user);
    return this.mapToResponse(updatedUser);
  }

  async changePassword(
    id: string,
    data: ChangePasswordRequest
  ): Promise<void> {
    await this.ensureRepository();
    if (!data.new_password || data.new_password.length < MIN_PASSWORD_LENGTH) {
      throw new Error(`Password must have at least ${MIN_PASSWORD_LENGTH} characters`);
    }

    const user = await this.userRepository!.findOne({
      where: { id },
    });

    if (!user) {
      throw new Error('User not found');
    }

    const passwordMatch = await bcrypt.compare(
      data.current_password,
      user.password_hash
    );

    if (!passwordMatch) {
      throw new Error('Current password is incorrect');
    }

    user.password_hash = await this.hashPassword(data.new_password);
    user.updated_at = new Date();
    await this.userRepository!.save(user);
  }

  async getUsersByStore(
    storeId: string,
    query: PaginationQuery
  ): Promise<PaginatedResponse<UserResponse>> {
    await this.ensureRepository();
    const page = query.page || 1;
    const limit = query.limit || 10;
    const skip = (page - 1) * limit;

    const qb = this.userRepository!.createQueryBuilder('u').where('u.store_id = :storeId', { storeId });
    applySearch(qb, query.search, ['u.first_name', 'u.last_name', 'u.email']);
    const order = query.order === 'ASC' ? 'ASC' : 'DESC';
    const [users, total] = await qb.orderBy('u.created_at', order).addOrderBy('u.id', order).skip(skip).take(limit).getManyAndCount();

    return {
      data: users.map((user) => this.mapToResponse(user)),
      pagination: {
        page,
        limit,
        total,
        total_pages: Math.ceil(total / limit),
      },
    };
  }

  async deactivateUser(id: string, storeId: string): Promise<UserResponse> {
    await this.ensureRepository();
    const user = await this.userRepository!.findOne({
      where: { id, store_id: storeId },
    });

    if (!user) {
      throw new Error('User not found');
    }

    user.active = false;
    user.updated_at = new Date();

    const updatedUser = await this.userRepository!.save(user);
    return this.mapToResponse(updatedUser);
  }

  async verifyPassword(password: string, hash: string): Promise<boolean> {
    return bcrypt.compare(password, hash);
  }

  private async hashPassword(password: string): Promise<string> {
    const salt = await bcrypt.genSalt(10);
    return bcrypt.hash(password, salt);
  }

  private mapToResponse(user: UserModel): UserResponse {
    return {
      id: user.id,
      email: user.email,
      first_name: user.first_name,
      last_name: user.last_name,
      phone: user.phone,
      role: user.role,
      active: user.active,
      is_platform_admin: user.is_platform_admin === true,
      created_at: user.created_at,
      updated_at: user.updated_at,
    };
  }
}

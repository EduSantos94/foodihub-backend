import { Repository } from 'typeorm';
import { applySearch } from '../utils/search.js';
import { createDataSource } from '../database/connection.js';
import { StoreModel } from '../database/models/StoreModel.js';
import { UserModel } from '../database/models/UserModel.js';
import { normalizeBrazilianFields } from '../utils/brazil.js';
import {
  CreateStoreRequest,
  UpdateStoreRequest,
  StoreResponse,
  PaginatedResponse,
  PaginationQuery,
} from '../types/index.js';

export class StoreService {
  private storeRepository?: Repository<StoreModel>;
  private userRepository?: Repository<UserModel>;

  private async ensureRepositories() {
    if (!this.storeRepository || !this.userRepository) {
      const dataSource = await createDataSource();
      this.storeRepository = dataSource.getRepository(StoreModel);
      this.userRepository = dataSource.getRepository(UserModel);
    }
  }

  async createStore(data: CreateStoreRequest): Promise<StoreResponse> {
    await this.ensureRepositories();
    const existingStore = await this.storeRepository!.findOne({
      where: { document: data.document },
    });

    if (existingStore) {
      throw new Error('Store with this document already exists');
    }

    const store = this.storeRepository!.create({
      name: data.name,
      email: data.email,
      phone: data.phone,
      document: data.document,
      address: data.address,
      city: data.city,
      state: data.state,
      zip_code: data.zip_code,
      country: data.country || 'Brasil',
      active: true,
    });

    const savedStore = await this.storeRepository!.save(store);
    return this.mapToResponse(savedStore);
  }

  async getStoreById(id: string): Promise<StoreResponse> {
    await this.ensureRepositories();
    const store = await this.storeRepository!.findOne({
      where: { id, deleted_at: null },
    });

    if (!store) {
      throw new Error('Store not found');
    }

    return this.mapToResponse(store);
  }

  async updateStore(
    id: string,
    data: UpdateStoreRequest
  ): Promise<StoreResponse> {
    await this.ensureRepositories();
    const store = await this.storeRepository!.findOne({
      where: { id, deleted_at: null },
    });

    if (!store) {
      throw new Error('Store not found');
    }

    const normalized = normalizeBrazilianFields({ cnpj: data.document, phone: data.phone, zip_code: data.zip_code, state: data.state });
    Object.assign(store, data, {
      ...(normalized.cnpj ? { document: normalized.cnpj } : {}),
      ...(normalized.phone ? { phone: normalized.phone } : {}),
      ...(normalized.zip_code ? { zip_code: normalized.zip_code } : {}),
      ...(normalized.state ? { state: normalized.state } : {}),
    });
    store.updated_at = new Date();

    const updatedStore = await this.storeRepository!.save(store);
    return this.mapToResponse(updatedStore);
  }

  /** Every store that was not deleted, active or not (platform administrator only). */
  async listStores(query: PaginationQuery): Promise<PaginatedResponse<StoreResponse>> {
    await this.ensureRepositories();
    const page = query.page || 1;
    const limit = query.limit || 10;
    const qb = this.storeRepository!.createQueryBuilder('s');
    applySearch(qb, query.search, ['s.name', 's.email', 's.city'], ['s.document', 's.phone']);
    const [stores, total] = await qb
      .orderBy('s.created_at', 'DESC')
      .addOrderBy('s.id', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();
    return {
      data: stores.map((s) => this.mapToResponse(s)),
      pagination: { page, limit, total, total_pages: Math.ceil(total / limit) },
    };
  }

  async activateStore(id: string): Promise<StoreResponse> {
    await this.ensureRepositories();
    const store = await this.storeRepository!.findOne({ where: { id } });
    if (!store) throw new Error('Store not found');
    store.active = true;
    store.updated_at = new Date();
    return this.mapToResponse(await this.storeRepository!.save(store));
  }

  async deactivateStore(id: string): Promise<StoreResponse> {
    await this.ensureRepositories();
    const store = await this.storeRepository!.findOne({
      where: { id, deleted_at: null },
    });

    if (!store) {
      throw new Error('Store not found');
    }

    store.active = false;
    store.updated_at = new Date();

    const updatedStore = await this.storeRepository!.save(store);
    return this.mapToResponse(updatedStore);
  }

  async softDeleteStore(id: string): Promise<void> {
    await this.ensureRepositories();
    const store = await this.storeRepository!.findOne({
      where: { id, deleted_at: null },
    });

    if (!store) {
      throw new Error('Store not found');
    }

    store.deleted_at = new Date();
    await this.storeRepository!.save(store);
  }

  /** Removes the row for good. Only meant to undo a registration that failed halfway. */
  async hardDeleteStore(id: string): Promise<void> {
    await this.ensureRepositories();
    await this.storeRepository!.delete({ id });
  }

  async getUserCountByStore(storeId: string): Promise<number> {
    await this.ensureRepositories();
    return this.userRepository!.count({
      where: { store_id: storeId },
    });
  }

  private mapToResponse(store: StoreModel): StoreResponse {
    return {
      id: store.id,
      name: store.name,
      email: store.email,
      phone: store.phone,
      document: store.document,
      address: store.address,
      city: store.city,
      state: store.state,
      zip_code: store.zip_code,
      country: store.country,
      active: store.active,
      created_at: store.created_at,
      updated_at: store.updated_at,
    };
  }
}

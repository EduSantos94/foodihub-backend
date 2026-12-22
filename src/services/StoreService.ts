import { Repository } from 'typeorm';
import { applySearch } from '../utils/search.js';
import { createDataSource } from '../database/connection.js';
import { StoreModel } from '../database/models/StoreModel.js';
import { UserModel } from '../database/models/UserModel.js';
import { normalizeBrazilianFields } from '../utils/brazil.js';
import { pick } from '../utils/pick.js';
import { IN_LAST_30_DAYS } from '../database/queries/salesSql.js';
import { AuditLogModel } from '../database/models/AuditLogModel.js';
import {
  CreateStoreRequest,
  UpdateStoreRequest,
  StoreResponse,
  PaginatedResponse,
  PaginationQuery,
  StoreStats,
  AuditLogEntry,
} from '../types/index.js';

const CARD_DAYS_FIELDS = ['card_debit_days', 'card_credit_days'] as const;
const CARD_FEE_FIELDS = ['card_debit_fee_percent', 'card_credit_fee_percent'] as const;
/** Every field an update may change; which of them a caller may send is decided by the controller. */
const UPDATABLE_FIELDS = ['name', 'email', 'phone', 'document', 'address', 'city', 'state', 'zip_code', 'country', ...CARD_DAYS_FIELDS, ...CARD_FEE_FIELDS] as const;

/** Card machine settings: days a whole number 0–365, fee a number 0–100 (kept with 2 decimals). */
function validateCardSettings(data: UpdateStoreRequest): void {
  for (const key of CARD_DAYS_FIELDS) {
    const v = data[key];
    if (v !== undefined && !(Number.isInteger(v) && v >= 0 && v <= 365)) throw new Error(`${key} must be a whole number from 0 to 365`);
  }
  for (const key of CARD_FEE_FIELDS) {
    const v = data[key];
    if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100) throw new Error(`${key} must be a number from 0 to 100`);
    data[key] = Math.round(v * 100) / 100;
  }
}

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
    data = pick(data, UPDATABLE_FIELDS);
    validateCardSettings(data);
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
    const stats = await this.statsByStore(stores.map((s) => s.id));
    return {
      data: stores.map((s) => ({ ...this.mapToResponse(s), stats: stats.get(s.id) })),
      pagination: { page, limit, total, total_pages: Math.ceil(total / limit) },
    };
  }

  /**
   * The platform's access history (support access in and out, and each change made inside a store), newest first.
   * `store_id` narrows it to one store; the search looks at the store, the person and the description.
   */
  async listAuditLogs(query: PaginationQuery & { store_id?: string }): Promise<PaginatedResponse<AuditLogEntry>> {
    await this.ensureRepositories();
    const page = query.page || 1;
    const limit = query.limit || 10;
    const userName = "CONCAT_WS(' ', u.first_name, u.last_name)";
    const qb = this.storeRepository!.manager.createQueryBuilder(AuditLogModel, 'l')
      .leftJoin(StoreModel, 'st', 'st.id = l.store_id')
      .leftJoin(UserModel, 'u', 'u.id = l.user_id');
    if (query.store_id) qb.andWhere('l.store_id = :storeId', { storeId: query.store_id });
    applySearch(qb, query.search, ['st.name', userName, 'u.email', 'l.description', 'l.entity_type']);
    const total = await qb.getCount();
    const rows = await qb
      .select(['l.id AS id', 'l.created_at AS created_at', 'l.action AS action', 'l.entity_type AS entity_type', 'l.entity_id AS entity_id',
        'l.description AS description', 'l.ip_address AS ip_address', 'l.store_id AS store_id', 'st.name AS store_name',
        `NULLIF(${userName}, '') AS user_name`, 'u.email AS user_email'])
      .orderBy('l.created_at', 'DESC')
      .addOrderBy('l.id', 'DESC')
      .offset((page - 1) * limit)
      .limit(limit)
      .getRawMany();
    return { data: rows, pagination: { page, limit, total, total_pages: Math.ceil(total / limit) } };
  }

  /** Sales of the last 30 days (not cancelled), last sale and users of each store, in one query for the page. */
  private async statsByStore(ids: string[]): Promise<Map<string, StoreStats>> {
    if (ids.length === 0) return new Map();
    const rows = await this.storeRepository!.query(
      `SELECT st.id,
              COALESCE(SUM(s.total_amount) FILTER (WHERE ${IN_LAST_30_DAYS}), 0) AS revenue_30d,
              COUNT(s.id) FILTER (WHERE ${IN_LAST_30_DAYS}) AS sales_30d,
              MAX(s.sale_date) AS last_sale_at,
              (SELECT COUNT(*) FROM users u WHERE u.store_id = st.id AND u.deleted_at IS NULL) AS users_count
         FROM unnest($1::uuid[]) AS st(id)
         LEFT JOIN sales s ON s.store_id = st.id AND s.status <> 'cancelled'
        GROUP BY st.id`,
      [ids]
    );
    return new Map(rows.map((r: any) => [r.id, {
      revenue_30d: Number(r.revenue_30d),
      sales_30d: Number(r.sales_30d),
      last_sale_at: r.last_sale_at ?? null,
      users_count: Number(r.users_count),
    }]));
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
      card_debit_days: Number(store.card_debit_days),
      card_debit_fee_percent: Number(store.card_debit_fee_percent),
      card_credit_days: Number(store.card_credit_days),
      card_credit_fee_percent: Number(store.card_credit_fee_percent),
      created_at: store.created_at,
      updated_at: store.updated_at,
    };
  }
}

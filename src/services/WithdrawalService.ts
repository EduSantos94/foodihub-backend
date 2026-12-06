import { randomUUID } from 'crypto';
import { Repository } from 'typeorm';
import { applySearch } from '../utils/search.js';
import { createDataSource } from '../database/connection.js';
import { bulkInsert } from '../database/queries/bulkInsert.js';
import { OwnerWithdrawalModel } from '../database/models/OwnerWithdrawalModel.js';
import { ImportResult, parseDate, runImport, text } from './importCommon.js';
import { MAX_WITHDRAWAL_AMOUNT, prepareWithdrawalRow, WithdrawalImportRow } from './withdrawalImport.js';
import { CreateWithdrawalRequest, PaginatedResponse, UpdateWithdrawalRequest, WithdrawalResponse } from '../types/index.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Owner withdrawals (pró-labore): money the owners take out of the store. Admin/manager only (see the routes).
 * Every query is scoped to the store from the token; another store's id answers "not found".
 */
export class WithdrawalService {
  private repo?: Repository<OwnerWithdrawalModel>;

  private async repository(): Promise<Repository<OwnerWithdrawalModel>> {
    if (!this.repo) this.repo = (await createDataSource()).getRepository(OwnerWithdrawalModel);
    return this.repo;
  }

  /** Withdrawals of a period, newest first; `total_amount` sums the whole filtered list (not just the page). */
  async list(
    storeId: string,
    query: { page?: number; limit?: number; from?: string; to?: string; search?: string }
  ): Promise<PaginatedResponse<WithdrawalResponse> & { total_amount: number }> {
    const repo = await this.repository();
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 10));
    const from = query.from ? parseDate(query.from)?.date : undefined;
    const to = query.to ? parseDate(query.to)?.date : undefined;
    if ((query.from && !from) || (query.to && !to)) throw new Error('from and to must be dates (DD/MM/AAAA or YYYY-MM-DD)');

    const filtered = () => {
      const qb = repo.createQueryBuilder('w').where('w.store_id = :storeId', { storeId });
      if (from || to) qb.andWhere('w.withdrawn_on BETWEEN :from AND :to', { from: from ?? '0001-01-01', to: to ?? '9999-12-31' });
      return applySearch(qb, query.search, ['w.description', 'w.category', 'w.notes']);
    };
    const [rows, total] = await filtered()
      .orderBy('w.withdrawn_on', 'DESC')
      .addOrderBy('w.created_at', 'DESC')
      .addOrderBy('w.id', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();
    const sum = await filtered().select('COALESCE(SUM(w.amount), 0)', 'sum').getRawOne();
    return {
      data: rows.map((r) => this.map(r)),
      pagination: { page, limit, total, total_pages: Math.ceil(total / limit) },
      total_amount: Number(sum?.sum ?? 0),
    };
  }

  async get(id: string, storeId: string): Promise<WithdrawalResponse> {
    return this.map(await this.find(id, storeId));
  }

  async create(storeId: string, userId: string | undefined, data: CreateWithdrawalRequest): Promise<WithdrawalResponse> {
    const repo = await this.repository();
    const values = this.validate(data ?? ({} as CreateWithdrawalRequest), true);
    const saved = await repo.save(repo.create({ ...values, store_id: storeId, created_by: userId ?? null }));
    return this.map(saved);
  }

  async update(id: string, storeId: string, data: UpdateWithdrawalRequest): Promise<WithdrawalResponse> {
    const repo = await this.repository();
    await this.find(id, storeId);
    const values = this.validate(data ?? {}, false);
    if (Object.keys(values).length > 0) await repo.update({ id, store_id: storeId }, { ...values, updated_at: new Date() });
    return this.get(id, storeId);
  }

  async remove(id: string, storeId: string): Promise<void> {
    const repo = await this.repository();
    await this.find(id, storeId);
    await repo.delete({ id, store_id: storeId });
  }

  /** Imports withdrawals from a spreadsheet. A row without a date takes `default_date`. Returns a batch_id for undo. */
  async importWithdrawals(storeId: string, rows: WithdrawalImportRow[], options: { dry_run?: boolean; default_date?: string } = {}): Promise<ImportResult> {
    let defaultDate: string | undefined;
    if (options.default_date !== undefined) {
      defaultDate = parseDate(options.default_date)?.date;
      if (!defaultDate) throw new Error('default_date must be a date (DD/MM/AAAA or YYYY-MM-DD)');
    }
    const ds = await createDataSource();
    const batchId = randomUUID();
    const result = await runImport(rows, options.dry_run === true, {
      prepare: (raw) => prepareWithdrawalRow(raw, defaultDate),
      check: () => undefined,
      insert: (items) => bulkInsert(ds, OwnerWithdrawalModel, items.map((i) => ({ ...i, store_id: storeId, import_batch_id: batchId }))),
    });
    if (!result.dry_run && result.created > 0) {
      result.batch_id = batchId;
      result.records = result.created;
    }
    return result;
  }

  /** Removes everything one import created. */
  async undoImport(storeId: string, batchId: string): Promise<{ deleted: number }> {
    if (!UUID.test(batchId)) throw new Error('Invalid batch id');
    const repo = await this.repository();
    const res = await repo.delete({ store_id: storeId, import_batch_id: batchId });
    if (!res.affected) throw new Error('Import batch not found');
    return { deleted: res.affected };
  }

  private async find(id: string, storeId: string): Promise<OwnerWithdrawalModel> {
    if (!UUID.test(String(id))) throw new Error('Withdrawal not found');
    const row = await (await this.repository()).findOne({ where: { id, store_id: storeId } });
    if (!row) throw new Error('Withdrawal not found');
    return row;
  }

  /** Whitelists and checks the fields; on create, date, description and amount are required. */
  private validate(data: UpdateWithdrawalRequest, creating: boolean): Partial<OwnerWithdrawalModel> {
    const out: Partial<OwnerWithdrawalModel> = {};
    if (data.withdrawn_on !== undefined || creating) {
      const d = parseDate(data.withdrawn_on);
      if (!d) throw new Error('withdrawn_on must be a date (DD/MM/AAAA or YYYY-MM-DD)');
      out.withdrawn_on = d.date;
    }
    if (data.description !== undefined || creating) {
      const t = text(data.description);
      if (!t) throw new Error('description is required');
      if (t.length > 255) throw new Error('description must have at most 255 characters');
      out.description = t;
    }
    if (data.amount !== undefined || creating) {
      if (typeof data.amount !== 'number' || !Number.isFinite(data.amount) || data.amount <= 0 || data.amount > MAX_WITHDRAWAL_AMOUNT) {
        throw new Error(`amount must be a number greater than 0 and at most ${MAX_WITHDRAWAL_AMOUNT}`);
      }
      out.amount = Math.round(data.amount * 100) / 100;
    }
    if (data.category !== undefined) {
      const t = text(data.category);
      if (t.length > 100) throw new Error('category must have at most 100 characters');
      out.category = t || null;
    }
    if (data.notes !== undefined) out.notes = text(data.notes) || null;
    return out;
  }

  private map(w: OwnerWithdrawalModel): WithdrawalResponse {
    return {
      id: w.id,
      store_id: w.store_id,
      withdrawn_on: typeof w.withdrawn_on === 'string' ? w.withdrawn_on : new Date(w.withdrawn_on as unknown as Date).toISOString().slice(0, 10),
      description: w.description,
      category: w.category ?? null,
      amount: Number(w.amount),
      notes: w.notes ?? null,
      import_batch_id: w.import_batch_id ?? null,
      created_by: w.created_by ?? null,
      created_at: w.created_at,
      updated_at: w.updated_at,
    };
  }
}

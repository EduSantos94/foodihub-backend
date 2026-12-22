import { createDataSource } from '../database/connection.js';
import { FixedCostModel } from '../database/models/FixedCostModel.js';
import { FixedCostQueries } from '../database/queries/FixedCostQueries.js';
import { pick } from '../utils/pick.js';
import { isUuid } from '../utils/uuid.js';
import { FixedCostRequest, FixedCostResponse, PaginatedResponse, PaginationQuery } from '../types/index.js';

const NAME_ERROR = 'name is required';
const AMOUNT_ERROR = 'monthly_amount must be a number of at least 0 with up to 2 decimals';
const MAX_AMOUNT = 9999999999.99;

/** Monthly fixed costs of the store (gas, rent, labor). Admin/manager only (see the routes). */
export class FixedCostService {
  private queries?: FixedCostQueries;

  private async ensureQueries(): Promise<FixedCostQueries> {
    if (!this.queries) this.queries = new FixedCostQueries((await createDataSource()).getRepository(FixedCostModel));
    return this.queries;
  }

  /** Active first, by name; `summary.monthly_total` sums the active ones of the whole store. */
  async list(storeId: string, query: PaginationQuery): Promise<PaginatedResponse<FixedCostResponse> & { summary: { monthly_total: number } }> {
    const q = await this.ensureQueries();
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 10));
    const [[rows, total], monthlyTotal] = await Promise.all([q.list(storeId, (page - 1) * limit, limit, query.search), q.monthlyTotal(storeId)]);
    return {
      data: rows.map(map),
      pagination: { page, limit, total, total_pages: Math.ceil(total / limit) },
      summary: { monthly_total: monthlyTotal },
    };
  }

  async create(storeId: string, data: FixedCostRequest): Promise<FixedCostResponse> {
    const q = await this.ensureQueries();
    return map(await q.create({ active: true, ...validate(data ?? {}, true), store_id: storeId }));
  }

  async update(id: string, storeId: string, data: FixedCostRequest): Promise<FixedCostResponse> {
    const q = await this.ensureQueries();
    await find(q, id, storeId);
    return map((await q.update(id, storeId, validate(data ?? {}, false)))!);
  }

  async remove(id: string, storeId: string): Promise<void> {
    const q = await this.ensureQueries();
    await find(q, id, storeId);
    await q.delete(id, storeId);
  }
}

async function find(q: FixedCostQueries, id: string, storeId: string): Promise<FixedCostModel> {
  const row = isUuid(id) ? await q.find(id, storeId) : null;
  if (!row) throw new Error('Fixed cost not found');
  return row;
}

/** Whitelists and checks the fields; on create, name and monthly_amount are required. */
export function validate(data: FixedCostRequest, creating: boolean): Partial<FixedCostModel> {
  const out: Partial<FixedCostModel> = pick(data, ['name', 'monthly_amount', 'active']);
  if (out.name !== undefined || creating) {
    const name = typeof out.name === 'string' ? out.name.trim() : '';
    if (!name) throw new Error(NAME_ERROR);
    if (name.length > 100) throw new Error('name must have at most 100 characters');
    out.name = name;
  }
  if (out.monthly_amount !== undefined || creating) {
    const v = out.monthly_amount;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > MAX_AMOUNT || Math.abs(Math.round(v * 100) - v * 100) > 1e-6) {
      throw new Error(AMOUNT_ERROR);
    }
    out.monthly_amount = Math.round(v * 100) / 100;
  }
  if (out.active !== undefined && typeof out.active !== 'boolean') throw new Error('active must be true or false');
  return out;
}

const map = (f: FixedCostModel): FixedCostResponse => ({
  id: f.id,
  name: f.name,
  monthly_amount: Number(f.monthly_amount),
  active: f.active,
  created_at: f.created_at,
  updated_at: f.updated_at,
});

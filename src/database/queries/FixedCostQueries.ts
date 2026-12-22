import { Repository } from 'typeorm';
import { applySearch } from '../../utils/search.js';
import { FixedCostModel } from '../models/FixedCostModel.js';
import { Sql } from './recipeQueries.js';

/** Sum of the store's active monthly fixed costs (used by the list summary and the profit report). */
export async function findFixedCostsMonthly(db: Sql, storeId: string): Promise<number> {
  const [row] = await db.query('SELECT COALESCE(SUM(monthly_amount), 0) AS total FROM fixed_costs WHERE store_id = $1 AND active', [storeId]);
  return Number(row?.total ?? 0);
}

export class FixedCostQueries {
  constructor(private repo: Repository<FixedCostModel>) {}

  list(storeId: string, skip: number, take: number, search?: string): Promise<[FixedCostModel[], number]> {
    const qb = this.repo.createQueryBuilder('f').where('f.store_id = :storeId', { storeId });
    return applySearch(qb, search, ['f.name'])
      .orderBy('f.active', 'DESC')
      .addOrderBy('f.name', 'ASC')
      .addOrderBy('f.id', 'ASC')
      .skip(skip)
      .take(take)
      .getManyAndCount();
  }

  monthlyTotal(storeId: string): Promise<number> {
    return findFixedCostsMonthly(this.repo.manager, storeId);
  }

  find(id: string, storeId: string): Promise<FixedCostModel | null> {
    return this.repo.findOne({ where: { id, store_id: storeId } });
  }

  create(data: Partial<FixedCostModel>): Promise<FixedCostModel> {
    return this.repo.save(this.repo.create(data));
  }

  async update(id: string, storeId: string, data: Partial<FixedCostModel>): Promise<FixedCostModel | null> {
    await this.repo.update({ id, store_id: storeId }, { ...data, updated_at: new Date() });
    return this.find(id, storeId);
  }

  async delete(id: string, storeId: string): Promise<void> {
    await this.repo.delete({ id, store_id: storeId });
  }
}

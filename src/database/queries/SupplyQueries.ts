import { Repository } from 'typeorm';
import { SupplyModel } from '../models/SupplyModel.js';
import { applySearch } from '../../utils/search.js';

export class SupplyQueries {
  constructor(private supplyRepository: Repository<SupplyModel>) {}

  async createSupply(data: Partial<SupplyModel>): Promise<SupplyModel> {
    const supply = this.supplyRepository.create(data);
    return this.supplyRepository.save(supply);
  }

  async findSupplyById(id: string, storeId: string): Promise<SupplyModel | null> {
    return this.supplyRepository.findOne({
      where: { id, store_id: storeId, active: undefined },
    });
  }

  async findSupplyByName(name: string, storeId: string): Promise<SupplyModel | null> {
    return this.supplyRepository.findOne({
      where: { name, store_id: storeId },
    });
  }

  async findAllByStore(
    storeId: string,
    onlyActive = false,
    skip = 0,
    take = 10,
    search?: string
  ): Promise<[SupplyModel[], number]> {
    const qb = this.supplyRepository.createQueryBuilder('s').where('s.store_id = :storeId', { storeId });
    if (onlyActive) qb.andWhere('s.active = true');
    applySearch(qb, search, ['s.name', 's.description', 's.unit_measure']);
    return qb.orderBy('s.name', 'ASC').addOrderBy('s.id', 'ASC').skip(skip).take(take).getManyAndCount();
  }

  async updateSupply(id: string, storeId: string, data: Partial<SupplyModel>): Promise<SupplyModel | null> {
    await this.supplyRepository.update({ id, store_id: storeId }, data);
    return this.findSupplyById(id, storeId);
  }

  async deleteSupply(id: string, storeId: string): Promise<boolean> {
    const result = await this.supplyRepository.delete({ id, store_id: storeId });
    return (result.affected || 0) > 0;
  }
}

import { Repository } from 'typeorm';
import { CategoryModel } from '../models/CategoryModel.js';
import { applySearch } from '../../utils/search.js';

export class CategoryQueries {
  constructor(private categoryRepository: Repository<CategoryModel>) {}

  async createCategory(data: Partial<CategoryModel>): Promise<CategoryModel> {
    const category = this.categoryRepository.create(data);
    return this.categoryRepository.save(category);
  }

  async findCategoryById(id: string): Promise<CategoryModel | null> {
    return this.categoryRepository.findOne({
      where: { id },
    });
  }

  async findCategoryByName(name: string): Promise<CategoryModel | null> {
    return this.categoryRepository.findOne({
      where: { name },
    });
  }

  async findAllCategories(onlyActive = false, skip = 0, take = 10, search?: string): Promise<[CategoryModel[], number]> {
    const qb = this.categoryRepository.createQueryBuilder('c');
    if (onlyActive) qb.andWhere('c.active = true');
    applySearch(qb, search, ['c.name', 'c.description']);
    return qb.orderBy('c.created_at', 'DESC').addOrderBy('c.id', 'DESC').skip(skip).take(take).getManyAndCount();
  }

  async updateCategory(id: string, data: Partial<CategoryModel>): Promise<CategoryModel | null> {
    await this.categoryRepository.update({ id }, data);
    return this.findCategoryById(id);
  }

  async deleteCategory(id: string): Promise<boolean> {
    const result = await this.categoryRepository.delete({ id });
    return (result.affected || 0) > 0;
  }
}

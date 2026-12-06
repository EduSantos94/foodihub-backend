import { Repository } from 'typeorm';
import { ProductModel } from '../models/ProductModel.js';
import { ProductSizeModel } from '../models/ProductSizeModel.js';
import { CategoryModel } from '../models/CategoryModel.js';
import { applySearch } from '../../utils/search.js';

export class ProductQueries {
  constructor(
    private productRepository: Repository<ProductModel>,
    private sizeRepository: Repository<ProductSizeModel>
  ) {}

  // ==================== Products ====================

  async findCategoryById(id: string): Promise<CategoryModel | null> {
    return this.productRepository.manager.getRepository(CategoryModel).findOne({ where: { id } });
  }

  async createProduct(data: Partial<ProductModel>): Promise<ProductModel> {
    const product = this.productRepository.create(data);
    return this.productRepository.save(product);
  }

  async findProductById(id: string, storeId: string): Promise<ProductModel | null> {
    return this.productRepository.findOne({
      where: { id, store_id: storeId, deleted_at: undefined },
      relations: ['sizes'],
    });
  }

  async findAllByStore(
    storeId: string,
    onlyActive = false,
    skip = 0,
    take = 10,
    search?: string
  ): Promise<[ProductModel[], number]> {
    const qb = this.productRepository
      .createQueryBuilder('p')
      .leftJoinAndSelect('p.sizes', 'sizes')
      .where('p.store_id = :storeId', { storeId });
    if (onlyActive) qb.andWhere('p.active = true');
    applySearch(qb, search, ['p.name', 'p.description']);
    return qb.orderBy('p.created_at', 'DESC').addOrderBy('p.id', 'DESC').skip(skip).take(take).getManyAndCount();
  }

  async updateProduct(
    id: string,
    storeId: string,
    data: Partial<ProductModel>
  ): Promise<ProductModel | null> {
    await this.productRepository.update({ id, store_id: storeId }, data);
    return this.findProductById(id, storeId);
  }

  async softDeleteProduct(id: string, storeId: string): Promise<boolean> {
    const result = await this.productRepository.update(
      { id, store_id: storeId },
      { deleted_at: new Date() }
    );
    return (result.affected || 0) > 0;
  }

  // ==================== Sizes ====================

  async createSize(data: Partial<ProductSizeModel>): Promise<ProductSizeModel> {
    const size = this.sizeRepository.create(data);
    return this.sizeRepository.save(size);
  }

  async findSizeById(id: string, storeId: string): Promise<ProductSizeModel | null> {
    return this.sizeRepository.findOne({
      where: { id, store_id: storeId },
    });
  }

  async findSizesByProduct(productId: string, storeId: string): Promise<ProductSizeModel[]> {
    return this.sizeRepository.find({
      where: { product_id: productId, store_id: storeId },
      order: { created_at: 'ASC' },
    });
  }

  async updateSize(
    id: string,
    storeId: string,
    data: Partial<ProductSizeModel>
  ): Promise<ProductSizeModel | null> {
    await this.sizeRepository.update({ id, store_id: storeId }, data);
    return this.findSizeById(id, storeId);
  }

  async deleteSize(id: string, storeId: string): Promise<boolean> {
    const result = await this.sizeRepository.delete({ id, store_id: storeId });
    return (result.affected || 0) > 0;
  }
}

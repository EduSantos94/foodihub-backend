import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';

/** A wholesale tier of a product: from min_quantity units (summed over the sale), unit_price each. */
@Entity('product_price_tiers')
@Index(['product_id'])
export class ProductPriceTierModel {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('uuid')
  product_id: string;

  @Column('int')
  min_quantity: number;

  @Column('decimal', { precision: 12, scale: 2 })
  unit_price: number;

  @CreateDateColumn()
  created_at: Date;
}

import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';

/** One line of a product's recipe ("ficha técnica"): a supply and how much of it, in the supply's unit. */
@Entity('product_supplies')
@Index(['store_id'])
@Index(['supply_id'])
export class ProductSupplyModel {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('uuid')
  store_id: string;

  @Column('uuid')
  product_id: string;

  @Column('uuid')
  supply_id: string;

  @Column('decimal', { precision: 12, scale: 4 })
  quantity: number;

  @CreateDateColumn()
  created_at: Date;
}

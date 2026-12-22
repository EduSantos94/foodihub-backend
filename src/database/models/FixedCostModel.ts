import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn, Index } from 'typeorm';

/** A monthly fixed cost of the store (gas, rent, labor); the profit report prorates the active ones by day. */
@Entity('fixed_costs')
@Index(['store_id'])
export class FixedCostModel {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('uuid')
  store_id: string;

  @Column('varchar', { length: 100 })
  name: string;

  // NUMERIC arrives as text: use Number()
  @Column('decimal', { precision: 12, scale: 2 })
  monthly_amount: number;

  @Column('boolean', { default: true })
  active: boolean;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}

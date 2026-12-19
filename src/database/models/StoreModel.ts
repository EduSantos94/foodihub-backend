import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  DeleteDateColumn,
  Index,
} from 'typeorm';

@Entity('stores')
@Index(['email'])
@Index(['document'])
@Index(['active'])
export class StoreModel {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('varchar', { length: 255 })
  name: string;

  @Column('varchar', { length: 255, unique: true })
  email: string;

  @Column('varchar', { length: 20, nullable: true })
  phone?: string;

  @Column('varchar', { length: 20, unique: true })
  document: string;

  @Column('text', { nullable: true })
  address?: string;

  @Column('varchar', { length: 100, nullable: true })
  city?: string;

  @Column('varchar', { length: 2, nullable: true })
  state?: string;

  @Column('varchar', { length: 10, nullable: true })
  zip_code?: string;

  @Column('varchar', { default: 'Brasil' })
  country: string;

  @Column('boolean', { default: true })
  active: boolean;

  // Card machine: days until a debit/credit sale is paid (D+N) and the fee it keeps, in percent.
  // DECIMAL arrives as text: use Number()
  @Column('int', { default: 1 })
  card_debit_days: number;

  @Column('decimal', { precision: 5, scale: 2, default: 0 })
  card_debit_fee_percent: number;

  @Column('int', { default: 30 })
  card_credit_days: number;

  @Column('decimal', { precision: 5, scale: 2, default: 0 })
  card_credit_fee_percent: number;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;

  @DeleteDateColumn({ nullable: true })
  deleted_at?: Date;
}

import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn, Index } from 'typeorm';

/** Money the owners take out of the store (pró-labore): kept apart from purchases. */
@Entity('owner_withdrawals')
@Index(['store_id', 'withdrawn_on'])
export class OwnerWithdrawalModel {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('uuid')
  store_id: string;

  // DATE comes back from pg as 'YYYY-MM-DD'
  @Column('date')
  withdrawn_on: string;

  @Column('varchar', { length: 255 })
  description: string;

  @Column('varchar', { length: 100, nullable: true })
  category?: string | null;

  // NUMERIC arrives as text: use Number()
  @Column('decimal', { precision: 12, scale: 2 })
  amount: number;

  @Column('text', { nullable: true })
  notes?: string | null;

  @Column('uuid', { nullable: true })
  import_batch_id?: string | null;

  @Column('uuid', { nullable: true })
  created_by?: string | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}

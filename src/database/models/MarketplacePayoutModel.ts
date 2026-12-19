import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn, Index } from 'typeorm';

export type PayoutOrigin = 'aiqfome';

/** A weekly payout a marketplace actually made to the store (to compare with the expected value). */
@Entity('marketplace_payouts')
@Index(['store_id', 'week_start'])
export class MarketplacePayoutModel {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('uuid')
  store_id: string;

  @Column('varchar', { length: 20 })
  origin: PayoutOrigin;

  // DATE comes back from pg as 'YYYY-MM-DD'; always a Sunday
  @Column('date')
  week_start: string;

  @Column('date')
  paid_on: string;

  // NUMERIC arrives as text: use Number(). Any sign (negative when the store owed commission)
  @Column('decimal', { precision: 12, scale: 2 })
  amount: number;

  @Column('text', { nullable: true })
  notes?: string | null;

  @Column('uuid', { nullable: true })
  created_by?: string | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}

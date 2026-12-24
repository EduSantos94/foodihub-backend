import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn, Index } from 'typeorm';

/** One monthly installment of a purchase (contas a pagar). paid_at NULL = still open. */
@Entity('purchase_installments')
@Index(['store_id', 'due_date'])
export class PurchaseInstallmentModel {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('uuid')
  store_id: string;

  @Column('uuid')
  purchase_id: string;

  @Column('smallint')
  number: number;

  @Column('date')
  due_date: string;

  // NUMERIC arrives as text: use Number()
  @Column('decimal', { precision: 12, scale: 2 })
  amount: number;

  @Column('date', { nullable: true })
  paid_at: string | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}

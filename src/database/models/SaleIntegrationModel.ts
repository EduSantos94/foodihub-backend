import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  Index,
  ManyToOne,
  JoinColumn,
} from 'typeorm';

export type SaleOrigin = 'ifood' | 'aiqfome' | 'manual' | 'app' | 'web';
export type SyncStatus = 'pending' | 'synced' | 'error' | 'cancelled';

@Entity('sale_integrations')
@Index(['origin'])
@Index(['external_id'])
@Index(['sync_status'])
@Index(['integration_id'])
export class SaleIntegrationModel {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('uuid', { unique: true })
  sale_id: string;

  @Column('uuid')
  integration_id: string;

  @Column('varchar', { length: 20, default: 'manual' })
  origin: SaleOrigin;

  @Column('varchar', { length: 100, nullable: true })
  external_id?: string;

  @Column('varchar', { length: 100, nullable: true })
  external_order_number?: string;

  @Column('jsonb', { nullable: true })
  origin_data?: Record<string, unknown>;

  @Column('varchar', { length: 20, default: 'pending' })
  sync_status: SyncStatus;

  @Column('timestamp', { nullable: true })
  last_sync?: Date;

  // Marketplace money (NULL for sales that did not come from a marketplace). NUMERIC arrives as text: use Number().
  @Column('decimal', { precision: 12, scale: 2, nullable: true })
  customer_paid?: number | null;

  @Column('decimal', { precision: 12, scale: 2, nullable: true })
  service_fee?: number | null;

  @Column('decimal', { precision: 12, scale: 2, nullable: true })
  platform_discount?: number | null;

  @Column('decimal', { precision: 5, scale: 2, nullable: true })
  platform_fee_rate?: number | null;

  @Column('decimal', { precision: 12, scale: 2, nullable: true })
  platform_fee?: number | null;

  // Can be negative: a cancelled order that the platform still charged
  @Column('decimal', { precision: 12, scale: 2, nullable: true })
  net_amount?: number | null;

  @Column('boolean', { nullable: true })
  paid_online?: boolean | null;

  // Set when someone corrected the order by hand: the next file import no longer overwrites it
  @Column('timestamp', { nullable: true })
  edited_at?: Date | null;

  @ManyToOne('SaleModel', 'integrations', { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'sale_id' })
  sale?: any;
}

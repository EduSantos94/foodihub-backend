import { Repository, EntityManager, In } from 'typeorm';
import { PurchaseModel } from '../models/PurchaseModel.js';
import { PurchaseItemModel } from '../models/PurchaseItemModel.js';
import { SupplierModel } from '../models/SupplierModel.js';
import { SupplyModel } from '../models/SupplyModel.js';
import { PurchaseInstallmentModel } from '../models/PurchaseInstallmentModel.js';
import { applySearch, normalizeSql } from '../../utils/search.js';
import { paymentFromInstallments, PlannedInstallment } from '../../services/installments.js';

export interface SupplyLine {
  supply_id: string;
  quantity: number;
}

export class PurchaseQueries {
  constructor(
    private purchaseRepository: Repository<PurchaseModel>,
    private itemRepository: Repository<PurchaseItemModel>
  ) {}

  async createPurchase(data: Partial<PurchaseModel>): Promise<PurchaseModel> {
    const purchase = this.purchaseRepository.create(data);
    return this.purchaseRepository.save(purchase);
  }

  async findSupplierById(id: string, storeId: string): Promise<SupplierModel | null> {
    return this.purchaseRepository.manager.getRepository(SupplierModel).findOne({
      where: { id, store_id: storeId },
    });
  }

  /** How many of the given supply ids belong to the store. */
  async countSuppliesInStore(ids: string[], storeId: string): Promise<number> {
    if (ids.length === 0) return 0;
    return this.purchaseRepository.manager.getRepository(SupplyModel).count({
      where: { id: In(ids), store_id: storeId },
    });
  }

  /**
   * Creates the purchase, its items and installments and adds the quantities to supplies.amount in a single
   * transaction: either everything is saved or nothing is. The payment fields follow the installments.
   */
  async createPurchaseWithItems(
    purchaseData: Partial<PurchaseModel>,
    items: Partial<PurchaseItemModel>[],
    installments: (PlannedInstallment & { paid_at: string | null })[]
  ): Promise<string> {
    return this.purchaseRepository.manager.transaction(async (tx) => {
      const payment = paymentFromInstallments(installments);
      const purchase = await tx.save(PurchaseModel, tx.create(PurchaseModel, { ...purchaseData, ...payment, payment_date: payment.payment_date as any }));
      await tx.save(
        PurchaseItemModel,
        tx.create(PurchaseItemModel, items.map((i) => ({ ...i, purchase_id: purchase.id })))
      );
      await tx.insert(PurchaseInstallmentModel, installments.map((i) => ({ ...i, store_id: purchase.store_id, purchase_id: purchase.id })));
      await this.applySupplyStock(tx, purchaseData.store_id!, items as SupplyLine[], 1);
      return purchase.id;
    });
  }

  /** Installments of a purchase of the store, by number. */
  async findInstallments(purchaseId: string, storeId: string): Promise<PurchaseInstallmentModel[]> {
    return this.purchaseRepository.manager.getRepository(PurchaseInstallmentModel).find({
      where: { purchase_id: purchaseId, store_id: storeId },
      order: { number: 'ASC' },
    });
  }

  /** How many installments each purchase has, and how many are paid. */
  async countInstallments(storeId: string, purchaseIds: string[]): Promise<Map<string, { count: number; paid: number }>> {
    if (!purchaseIds.length) return new Map();
    const rows: { purchase_id: string; count: number; paid: number }[] = await this.purchaseRepository.query(
      `SELECT purchase_id, COUNT(*)::int AS count, COUNT(paid_at)::int AS paid
         FROM purchase_installments WHERE store_id = $1 AND purchase_id = ANY($2::uuid[]) GROUP BY purchase_id`,
      [storeId, purchaseIds]
    );
    return new Map(rows.map((r) => [r.purchase_id, { count: r.count, paid: r.paid }]));
  }

  /**
   * Pays (`paidAt` a date) or reopens (`paidAt` null) one installment, or, without `installmentId`, every open one
   * (paying) or every one (reopening). Then derives the purchase's payment fields from its installments, in the same
   * transaction. Returns how many installments matched (0 = not found in this store).
   */
  async setInstallmentsPaid(storeId: string, purchaseId: string, paidAt: string | null, installmentId?: string): Promise<number> {
    return this.purchaseRepository.manager.transaction(async (tx) => {
      // lock the purchase so two changes at once cannot derive a stale status
      const [locked] = await tx.query('SELECT id FROM purchases WHERE id = $1 AND store_id = $2 FOR UPDATE', [purchaseId, storeId]);
      if (!locked) return 0;
      const params: unknown[] = [storeId, purchaseId, paidAt];
      let where = 'store_id = $1 AND purchase_id = $2';
      if (installmentId) where += ` AND id = $${params.push(installmentId)}`;
      else if (paidAt) where += ' AND paid_at IS NULL';
      const [, matched] = await tx.query(`UPDATE purchase_installments SET paid_at = $3, updated_at = NOW() WHERE ${where}`, params);
      const rows = await tx.query('SELECT amount, to_char(paid_at, \'YYYY-MM-DD\') AS paid_at FROM purchase_installments WHERE store_id = $1 AND purchase_id = $2', [storeId, purchaseId]);
      const p = paymentFromInstallments(rows);
      await tx.query(
        'UPDATE purchases SET payment_status = $3, paid_amount = $4, payment_date = $5, updated_at = NOW() WHERE id = $1 AND store_id = $2',
        [purchaseId, storeId, p.payment_status, p.paid_amount, p.payment_date]
      );
      return installmentId ? matched : 1;
    });
  }

  /** One installment (the total, due on the purchase date) for each purchase of an import batch that has none. */
  async addSingleInstallments(tx: EntityManager, storeId: string, batchId: string): Promise<void> {
    await tx.query(
      `INSERT INTO purchase_installments (store_id, purchase_id, number, due_date, amount, paid_at)
       SELECT p.store_id, p.id, 1, p.purchase_date, p.total_amount, CASE WHEN p.payment_status = 'paid' THEN COALESCE(p.payment_date, p.purchase_date) END
         FROM purchases p
        WHERE p.store_id = $1 AND p.import_batch_id = $2
          AND NOT EXISTS (SELECT 1 FROM purchase_installments i WHERE i.purchase_id = p.id)`,
      [storeId, batchId]
    );
  }

  /** Deletes the purchase and takes its quantities back out of supplies.amount, atomically. */
  async deletePurchaseAndRevertStock(id: string, storeId: string, items: SupplyLine[]): Promise<boolean> {
    return this.purchaseRepository.manager.transaction(async (tx) => {
      const result = await tx.delete(PurchaseModel, { id, store_id: storeId });
      if ((result.affected || 0) === 0) return false;
      await this.applySupplyStock(tx, storeId, items, -1);
      return true;
    });
  }

  async createItems(items: Partial<PurchaseItemModel>[]): Promise<PurchaseItemModel[]> {
    const created = this.itemRepository.create(items);
    return this.itemRepository.save(created);
  }

  async findPurchaseById(id: string, storeId: string): Promise<PurchaseModel | null> {
    return this.purchaseRepository.findOne({
      where: { id, store_id: storeId },
      relations: ['items'],
    });
  }

  async findAllByStore(
    storeId: string,
    skip = 0,
    take = 10,
    search?: string
  ): Promise<[PurchaseModel[], number]> {
    const qb = this.purchaseRepository
      .createQueryBuilder('p')
      .leftJoinAndSelect('p.items', 'items')
      .where('p.store_id = :storeId', { storeId });
    // number, invoice, notes, the supplier's name or the name of a bought supply
    applySearch(qb, search, [
      'p.purchase_number',
      'p.invoice_number',
      'p.notes',
      (w) => `EXISTS (SELECT 1 FROM suppliers sp WHERE sp.id = p.supplier_id AND sp.store_id = p.store_id
                AND ${normalizeSql('sp.name')} LIKE :${w})`,
      (w) => `EXISTS (SELECT 1 FROM purchase_items pi JOIN supplies su ON su.id = pi.supply_id
                WHERE pi.purchase_id = p.id AND ${normalizeSql('su.name')} LIKE :${w})`,
    ]);
    return qb.orderBy('p.purchase_date', 'DESC').addOrderBy('p.id', 'DESC').skip(skip).take(take).getManyAndCount();
  }

  /** Names of the given suppliers of the store, by id (soft-deleted ones included, so old purchases keep the name). */
  async findSupplierNames(storeId: string, ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const rows: { id: string; name: string }[] = await this.purchaseRepository.query(
      'SELECT id, name FROM suppliers WHERE store_id = $1 AND id = ANY($2::uuid[])',
      [storeId, ids]
    );
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  async updatePurchase(id: string, storeId: string, data: Partial<PurchaseModel>): Promise<PurchaseModel | null> {
    await this.purchaseRepository.update({ id, store_id: storeId }, data);
    return this.findPurchaseById(id, storeId);
  }

  async deletePurchase(id: string, storeId: string): Promise<boolean> {
    const result = await this.purchaseRepository.delete({ id, store_id: storeId });
    return (result.affected || 0) > 0;
  }

  // Adds (direction 1) or removes (direction -1) quantities from supplies.amount, never below 0.
  // Scoped by store_id so a purchase can never touch another tenant's supplies.
  private async applySupplyStock(
    tx: EntityManager,
    storeId: string,
    items: SupplyLine[],
    direction: 1 | -1
  ): Promise<void> {
    for (const item of items) {
      await tx.query(
        'UPDATE supplies SET amount = GREATEST(amount + $1, 0), updated_at = NOW() WHERE id = $2 AND store_id = $3',
        [direction * Number(item.quantity), item.supply_id, storeId]
      );
    }
  }

  async deleteItemsByPurchase(purchaseId: string): Promise<void> {
    await this.itemRepository.delete({ purchase_id: purchaseId });
  }

  async findItemsByPurchase(purchaseId: string): Promise<PurchaseItemModel[]> {
    return this.itemRepository.find({
      where: { purchase_id: purchaseId },
    });
  }
}

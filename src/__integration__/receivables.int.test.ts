import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { RUN, createTestStore, TestStore } from './helpers.js';
import { ReceivableService } from '../services/ReceivableService.js';
import { StoreService } from '../services/StoreService.js';
import { toUtcTimestamp } from '../services/importCommon.js';

const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

describe.skipIf(!RUN)('receivables: aiqfome weekly payouts and card machine settlements (real database)', () => {
  let t: TestStore;
  let otherStoreId: string;
  let integrationId: string;
  let today: string;
  let current: string; // Sunday of the current week
  let w1: string; // three weeks ago: payout date already passed, no payout recorded
  let w2: string; // two weeks ago: payout recorded
  const service = new ReceivableService();
  const stores = new StoreService();

  /** One sale at a Brasília time (stored in UTC, like the imports do), optionally with its aiqfome money. */
  const sale = async (
    at: string,
    s: { total: number; method: string; status?: string; paymentStatus?: string; paidAt?: string | null },
    aiqfome?: { fee: number; net: number; customerPaid: number | null; paidOnline: boolean | null }
  ) => {
    const [date, time] = at.split(' ');
    at = toUtcTimestamp({ date, time: `${time}:00` });
    const status = s.status ?? 'delivered';
    const paymentStatus = s.paymentStatus ?? (status === 'cancelled' ? 'cancelled' : 'paid');
    const paidAt = s.paidAt === undefined ? (paymentStatus === 'paid' ? at : null) : s.paidAt;
    const [row] = await t.ds.query(
      `INSERT INTO sales(store_id, sale_date, subtotal, total_amount, status, payment_method, payment_status, paid_at)
       VALUES ($1, $2, $3, $3, $4, $5, $6, $7) RETURNING id`,
      [t.storeId, at, s.total, status, s.method, paymentStatus, paidAt]
    );
    if (aiqfome) {
      await t.ds.query(
        `INSERT INTO sale_integrations(sale_id, integration_id, origin, external_id, platform_fee, net_amount, customer_paid, paid_online)
         VALUES ($1, $2, 'aiqfome', $3, $4, $5, $6, $7)`,
        [row.id, integrationId, `ext-${Math.random().toString(36).slice(2, 10)}`, aiqfome.fee, aiqfome.net, aiqfome.customerPaid, aiqfome.paidOnline]
      );
    }
  };

  beforeAll(async () => {
    t = await createTestStore('receivables');
    otherStoreId = (await t.ds.query("INSERT INTO stores(name, email, document) VALUES ('outra', $1, $2) RETURNING id", [`rcv-other-${Date.now()}@int-test.local`, String(Date.now()).slice(-14)]))[0].id;
    integrationId = (await t.ds.query("INSERT INTO integrations(store_id, name, type) VALUES ($1, 'aiqfome', 'aiqfome') RETURNING id", [t.storeId]))[0].id;
    today = (await t.ds.query("SELECT to_char((NOW() AT TIME ZONE 'UTC' - INTERVAL '3 hours')::date, 'YYYY-MM-DD') AS d"))[0].d;
    current = addDays(today, -new Date(`${today}T00:00:00Z`).getUTCDay());
    w1 = addDays(current, -21);
    w2 = addDays(current, -14);

    // Week 1 (Sunday to Saturday)
    await sale(`${w1} 12:00`, { total: 30, method: 'other' }, { fee: 4.5, net: 25.5, customerPaid: 21, paidOnline: true }); // online: balance 25.50
    await sale(`${addDays(w1, 6)} 23:30`, { total: 40, method: 'cash' }, { fee: 6, net: 34, customerPaid: 45, paidOnline: false }); // cash, Saturday: -11
    await sale(`${addDays(w1, 3)} 12:00`, { total: 0, method: 'pix', status: 'cancelled' }, { fee: 5.53, net: -5.53, customerPaid: 0, paidOnline: true }); // cancelled: -5.53
    await sale(`${addDays(w1, 2)} 12:00`, { total: 50, method: 'debit_card' }, { fee: 7.5, net: 42.5, customerPaid: 51, paidOnline: false }); // card on delivery: -8.50
    // Week 2: on Sunday just after midnight; paid online by credit card (paid_online NULL counts as online)
    await sale(`${w2} 00:30`, { total: 100, method: 'credit_card' }, { fee: 15, net: 85, customerPaid: 101, paidOnline: null });
    // Current week
    await sale(`${current} 12:00`, { total: 20, method: 'pix' }, { fee: 3, net: 17, customerPaid: 21, paidOnline: true });

    // Store sales by card
    await sale(`${addDays(today, -5)} 15:00`, { total: 120, method: 'credit_card' }); // lands today + 25
    await sale(`${addDays(today, -1)} 15:00`, { total: 80, method: 'debit_card', status: 'cancelled' }); // cancelled: left out
    await sale(`${addDays(today, -1)} 15:00`, { total: 60, method: 'debit_card', status: 'pending', paymentStatus: 'pending' }); // not paid: left out
  });
  afterAll(async () => {
    // payouts cascade with the store; the helper deletes the sales (and their sale_integrations) before the store
    await t?.ds.query('DELETE FROM stores WHERE id = $1', [otherStoreId]);
    await t?.cleanup();
  });

  it('stores the card machine settings and validates them', async () => {
    expect(await stores.getStoreById(t.storeId)).toMatchObject({ card_debit_days: 1, card_debit_fee_percent: 0, card_credit_days: 30, card_credit_fee_percent: 0 });
    await expect(stores.updateStore(t.storeId, { card_debit_days: 1.5 })).rejects.toThrow('card_debit_days must be a whole number from 0 to 365');
    await expect(stores.updateStore(t.storeId, { card_credit_fee_percent: 101 })).rejects.toThrow('card_credit_fee_percent must be a number from 0 to 100');
    const updated = await stores.updateStore(t.storeId, { card_debit_days: 1, card_debit_fee_percent: 2, card_credit_days: 30, card_credit_fee_percent: 3, active: false } as any);
    expect(updated).toMatchObject({ card_debit_days: 1, card_debit_fee_percent: 2, card_credit_days: 30, card_credit_fee_percent: 3, active: true });
  });

  it('groups aiqfome orders by week (Sunday to Saturday) with the expected payout on the Wednesday after', async () => {
    const weeks = await service.listAiqfomeWeeks(t.storeId, { from: w1, to: w2 });
    expect(weeks.map((w) => w.week_start)).toEqual([w2, w1]);
    expect(weeks[1]).toEqual({
      week_start: w1,
      week_end: addDays(w1, 6),
      payout_date: addDays(w1, 10),
      orders: 4,
      cancelled: 1,
      gross: 120,
      commission: 23.53,
      received_direct: 96,
      expected: 0.47,
      payout: null,
      difference: null,
      status: 'late',
    });
    expect(new Date(`${weeks[1].payout_date}T00:00:00Z`).getUTCDay()).toBe(3); // Wednesday
    expect(weeks[0]).toMatchObject({ orders: 1, gross: 100, expected: 85, status: 'late' });
  });

  it('records a payout and compares it with the expected value', async () => {
    await expect(service.createPayout(t.storeId, undefined, { week_start: addDays(w2, 1), paid_on: today, amount: 80 })).rejects.toThrow('week_start must be a Sunday');
    const [y, m, d] = addDays(w2, 10).split('-');
    const payout = await service.createPayout(t.storeId, undefined, { week_start: w2, paid_on: `${d}/${m}/${y}`, amount: 80, notes: 'depósito' });
    expect(payout).toMatchObject({ week_start: w2, paid_on: addDays(w2, 10), amount: 80, notes: 'depósito' });
    await expect(service.createPayout(t.storeId, undefined, { week_start: w2, paid_on: today, amount: 1 })).rejects.toThrow('A payout is already registered for this week');

    let [week] = await service.listAiqfomeWeeks(t.storeId, { from: w2, to: w2 });
    expect(week).toMatchObject({ expected: 85, payout: { id: payout.id, amount: 80, notes: 'depósito' }, difference: -5, status: 'received' });

    expect(await service.updatePayout(payout.id, t.storeId, { amount: 85.004, week_start: w1 } as any)).toMatchObject({ week_start: w2, amount: 85 });
    [week] = await service.listAiqfomeWeeks(t.storeId, { from: w2, to: w2 });
    expect(week.difference).toBe(0);

    // Another store cannot see, change or delete it
    await expect(service.updatePayout(payout.id, otherStoreId, { amount: 1 })).rejects.toThrow('Payout not found');
    await expect(service.removePayout(payout.id, otherStoreId)).rejects.toThrow('Payout not found');
    await expect(service.removePayout('not-a-uuid', t.storeId)).rejects.toThrow('Payout not found');
    expect(await service.listAiqfomeWeeks(otherStoreId, { from: w1, to: current })).toEqual([]);
  });

  it('lists the last 8 weeks by default, with the current one still open', async () => {
    const weeks = await service.listAiqfomeWeeks(t.storeId, {});
    expect(weeks.map((w) => [w.week_start, w.status])).toEqual([[current, 'open'], [w2, 'received'], [w1, 'late']]);
  });

  it('projects receivables per day: unpaid aiqfome weeks and card sales with the store fees', async () => {
    const r = await service.listReceivables(t.storeId, { from: w1, to: addDays(today, 30) });
    expect(r.from).toBe(w1);
    expect(r.entries).toEqual([
      // aiqfome order paid by card on delivery: the customer paid 51, debit D+1 with 2%
      { date: addDays(w1, 3), source: 'debit_card', count: 1, gross: 51, fee: 1.02, net: 49.98 },
      { date: addDays(w1, 10), source: 'aiqfome', week_start: w1, count: 4, gross: 0.47, fee: 0, net: 0.47, late: true },
      // the online aiqfome credit card order of week 2 is not a card receivable
      { date: addDays(today, 25), source: 'credit_card', count: 1, gross: 120, fee: 3.6, net: 116.4 },
    ]);
    expect(r.totals).toEqual({ aiqfome: 0.47, debit_card: 49.98, credit_card: 116.4, total: 166.85 });

    // Default period: today to today + 45; an overdue aiqfome week still shows, card sales before today do not
    const def = await service.listReceivables(t.storeId, {});
    expect(def).toMatchObject({ from: today, to: addDays(today, 45) });
    expect(def.entries.map((e) => e.source)).toEqual(['aiqfome', 'credit_card']);

    expect((await service.listReceivables(otherStoreId, { from: w1, to: addDays(today, 30) })).entries).toEqual([]);
    await expect(service.listReceivables(t.storeId, { from: 'ontem' })).rejects.toThrow('from and to must be dates');
  });
});

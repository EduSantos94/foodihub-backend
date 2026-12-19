import { DataSource, Repository } from 'typeorm';
import { createDataSource } from '../database/connection.js';
import { MarketplacePayoutModel } from '../database/models/MarketplacePayoutModel.js';
import { findAiqfomeReceivables, findAiqfomeWeeks, findCardReceivables } from '../database/queries/receivableQueries.js';
import { isUuid } from '../utils/uuid.js';
import { pick } from '../utils/pick.js';
import { BRAZIL_UTC_OFFSET_HOURS, parseDate, round2, text } from './importCommon.js';
import {
  AiqfomeWeekResponse,
  CreatePayoutRequest,
  PayoutResponse,
  ReceivableEntry,
  ReceivablesResponse,
  UpdatePayoutRequest,
} from '../types/index.js';

const DATE_ERROR = 'from and to must be dates (DD/MM/AAAA or YYYY-MM-DD)';
const DEFAULT_DAYS_AHEAD = 45;

/** Optional period from the query string; the defaults are applied by the caller. */
function parsePeriod(query: { from?: string; to?: string }): { from: string | null; to: string | null } {
  const from = query.from ? parseDate(query.from)?.date : null;
  const to = query.to ? parseDate(query.to)?.date : null;
  if (from === undefined || to === undefined) throw new Error(DATE_ERROR);
  if (from && to && from > to) throw new Error('from must not be after to');
  return { from, to };
}

const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
/** Today in Brasília (UTC−3), the calendar the receivable dates use. */
const today = () => new Date(Date.now() - BRAZIL_UTC_OFFSET_HOURS * 3600000).toISOString().slice(0, 10);

/**
 * Receivables: aiqfome weekly payouts (expected per week vs. the payout the store records) and the card machine
 * settlements. Admin/manager only (see the routes); every query is scoped to the store from the token.
 */
export class ReceivableService {
  private ds?: DataSource;
  private repo?: Repository<MarketplacePayoutModel>;

  private async ensureQueries(): Promise<void> {
    if (!this.ds) {
      this.ds = await createDataSource();
      this.repo = this.ds.getRepository(MarketplacePayoutModel);
    }
  }

  /** aiqfome weeks (Sunday start), newest first, with what is expected and the payout recorded. */
  async listAiqfomeWeeks(storeId: string, query: { from?: string; to?: string }): Promise<AiqfomeWeekResponse[]> {
    const { from, to } = parsePeriod(query);
    await this.ensureQueries();
    const rows = await findAiqfomeWeeks(this.ds!, storeId, from, to);
    return rows.map((r) => ({
      week_start: r.week_start,
      week_end: r.week_end,
      payout_date: r.payout_date,
      orders: Number(r.orders),
      cancelled: Number(r.cancelled),
      gross: Number(r.gross),
      commission: Number(r.commission),
      received_direct: Number(r.received_direct),
      expected: Number(r.expected),
      payout: r.payout_id ? { id: r.payout_id, paid_on: r.paid_on!, amount: Number(r.amount), notes: r.notes ?? null } : null,
      difference: r.difference === null ? null : Number(r.difference),
      status: r.status,
    }));
  }

  /** Money expected per day between `from` (default today) and `to` (default today + 45 days). */
  async listReceivables(storeId: string, query: { from?: string; to?: string }): Promise<ReceivablesResponse> {
    const period = parsePeriod(query);
    const from = period.from ?? today();
    const to = period.to ?? addDays(from, DEFAULT_DAYS_AHEAD);
    if (from > to) throw new Error('from must not be after to');
    await this.ensureQueries();
    const [aiqfome, cards] = await Promise.all([
      findAiqfomeReceivables(this.ds!, storeId, to),
      findCardReceivables(this.ds!, storeId, from, to),
    ]);

    const entries: ReceivableEntry[] = [
      ...aiqfome.map((r) => {
        const expected = Number(r.expected);
        return { date: r.date, source: 'aiqfome' as const, week_start: r.week_start, count: Number(r.count), gross: expected, fee: 0, net: expected, late: r.late };
      }),
      ...cards.map((r) => {
        const gross = Number(r.gross);
        const fee = Number(r.fee);
        return { date: r.date, source: r.source, count: Number(r.count), gross, fee, net: round2(gross - fee) };
      }),
    ].sort((a, b) => a.date.localeCompare(b.date) || a.source.localeCompare(b.source));

    const sum = (source?: string) => round2(entries.filter((e) => !source || e.source === source).reduce((s, e) => s + e.net, 0));
    return {
      from,
      to,
      entries,
      totals: { aiqfome: sum('aiqfome'), debit_card: sum('debit_card'), credit_card: sum('credit_card'), total: sum() },
    };
  }

  async createPayout(storeId: string, userId: string | undefined, data: CreatePayoutRequest): Promise<PayoutResponse> {
    const values = this.validate(data ?? ({} as CreatePayoutRequest), true);
    await this.ensureQueries();
    const exists = await this.repo!.findOne({ where: { store_id: storeId, origin: 'aiqfome', week_start: values.week_start } });
    if (exists) throw new Error('A payout is already registered for this week');
    try {
      const saved = await this.repo!.save(this.repo!.create({ ...values, store_id: storeId, origin: 'aiqfome', created_by: userId ?? null }));
      return this.map(saved);
    } catch (error: any) {
      // Two requests for the same week at once: the unique constraint decides
      if (error?.code === '23505') throw new Error('A payout is already registered for this week');
      throw error;
    }
  }

  async updatePayout(id: string, storeId: string, data: UpdatePayoutRequest): Promise<PayoutResponse> {
    const values = this.validate(pick(data ?? {}, ['paid_on', 'amount', 'notes']), false);
    await this.find(id, storeId);
    if (Object.keys(values).length > 0) await this.repo!.update({ id, store_id: storeId }, { ...values, updated_at: new Date() });
    return this.map(await this.find(id, storeId));
  }

  async removePayout(id: string, storeId: string): Promise<void> {
    await this.find(id, storeId);
    await this.repo!.delete({ id, store_id: storeId });
  }

  private async find(id: string, storeId: string): Promise<MarketplacePayoutModel> {
    if (!isUuid(id)) throw new Error('Payout not found');
    await this.ensureQueries();
    const row = await this.repo!.findOne({ where: { id, store_id: storeId } });
    if (!row) throw new Error('Payout not found');
    return row;
  }

  /** Whitelists and checks the fields; on create, week, payment day and amount are required. */
  private validate(data: Partial<CreatePayoutRequest>, creating: boolean): Partial<MarketplacePayoutModel> {
    const out: Partial<MarketplacePayoutModel> = {};
    if (creating) {
      const week = parseDate(data.week_start)?.date;
      if (!week) throw new Error('week_start must be a date (DD/MM/AAAA or YYYY-MM-DD)');
      if (new Date(`${week}T00:00:00Z`).getUTCDay() !== 0) throw new Error('week_start must be a Sunday');
      out.week_start = week;
    }
    if (data.paid_on !== undefined || creating) {
      const d = parseDate(data.paid_on)?.date;
      if (!d) throw new Error('paid_on must be a date (DD/MM/AAAA or YYYY-MM-DD)');
      out.paid_on = d;
    }
    if (data.amount !== undefined || creating) {
      if (typeof data.amount !== 'number' || !Number.isFinite(data.amount) || Math.abs(data.amount) >= 1e10) {
        throw new Error('amount must be a number');
      }
      out.amount = round2(data.amount);
    }
    if (data.notes !== undefined) out.notes = text(data.notes) || null;
    return out;
  }

  private map(p: MarketplacePayoutModel): PayoutResponse {
    return { id: p.id, week_start: p.week_start, paid_on: p.paid_on, amount: Number(p.amount), notes: p.notes ?? null };
  }
}

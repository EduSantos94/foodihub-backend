import { BRAZIL_UTC_OFFSET_HOURS, parseDate, round2 } from './importCommon.js';

/** Periods taken from the query string (`?from=&to=`) by the money reports. Dates are `YYYY-MM-DD`. */

export const DATE_ERROR = 'from and to must be dates (DD/MM/AAAA or YYYY-MM-DD)';

/** Optional period from the query string (DD/MM/AAAA or YYYY-MM-DD); the defaults are applied by the caller. */
export function parsePeriod(query: { from?: string; to?: string }): { from: string | null; to: string | null } {
  const from = query.from ? parseDate(query.from)?.date : null;
  const to = query.to ? parseDate(query.to)?.date : null;
  if (from === undefined || to === undefined) throw new Error(DATE_ERROR);
  if (from && to && from > to) throw new Error('from must not be after to');
  return { from, to };
}

export const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

/** Days from `from` to `to`, both included. */
export const daysBetween = (from: string, to: string) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000 + 1;

/** Today in Brasília (UTC−3), the calendar the reports use. */
export const today = () => new Date(Date.now() - BRAZIL_UTC_OFFSET_HOURS * 3600000).toISOString().slice(0, 10);

/** `YYYY-MM` of the month `offset` months after the month of `date`. */
export const addMonths = (date: string, offset: number) => {
  const d = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1 + offset, 1));
  return d.toISOString().slice(0, 7);
};

/** Last day (`YYYY-MM-DD`) of the month of `date`. */
export const monthEnd = (date: string) => addDays(`${addMonths(date, 1)}-01`, -1);

/**
 * Part of a monthly amount that falls in [from, to] (both included): for each calendar month touched,
 * monthly × days of the month inside the period / days of the month. Rounded to cents.
 */
export function proratedFixedCost(monthly: number, from: string, to: string): number {
  let total = 0;
  for (let start = from; start <= to; start = addDays(monthEnd(start), 1)) {
    const end = monthEnd(start) < to ? monthEnd(start) : to;
    total += (monthly * daysBetween(start, end)) / daysBetween(`${start.slice(0, 7)}-01`, monthEnd(start));
  }
  return round2(total);
}

/**
 * Installments ("parcelas"), shared by purchases (contas a pagar) and card sales (recebíveis).
 * Rule: each part gets floor(total in cents / n) cents and the leftover cents go into the first part.
 * The card receivables follow the same rule in SQL (receivableQueries.ts `findCardReceivables`).
 */

export const MAX_INSTALLMENTS = 24;

/** Splits `total` into `count` parts by the rule above. */
export function splitAmount(total: number, count: number): number[] {
  const cents = Math.round(total * 100);
  const part = Math.floor(cents / count);
  return Array.from({ length: count }, (_, k) => (k === 0 ? cents - part * (count - 1) : part) / 100);
}

/** `date` (YYYY-MM-DD) plus `months`, with the day moved to the month's last day when it does not exist (31/01 + 1 = 28/02). */
export function addMonthsKeepingDay(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, lastDay))).toISOString().slice(0, 10);
}

export interface PlannedInstallment {
  number: number;
  due_date: string;
  amount: number;
}

/** `count` monthly installments of `total`, the first due on `firstDueDate`. */
export function planInstallments(total: number, count: number, firstDueDate: string): PlannedInstallment[] {
  return splitAmount(total, count).map((amount, k) => ({ number: k + 1, due_date: addMonthsKeepingDay(firstDueDate, k), amount }));
}

/** A whole number from 1 to 24, or the error `<field> must be a whole number from 1 to 24`. */
export function installmentCount(value: unknown, field: string): number {
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > MAX_INSTALLMENTS) {
    throw new Error(`${field} must be a whole number from 1 to ${MAX_INSTALLMENTS}`);
  }
  return value as number;
}

/**
 * A purchase's payment as derived from its installments: all paid → paid (paid_amount = their sum, payment_date =
 * the latest paid_at); some → partial; none → pending.
 */
export function paymentFromInstallments(installments: { amount: number | string; paid_at: string | null }[]): {
  payment_status: 'pending' | 'partial' | 'paid';
  paid_amount: number;
  payment_date: string | null;
} {
  const paid = installments.filter((i) => i.paid_at);
  const paid_amount = Math.round(paid.reduce((s, i) => s + Number(i.amount) * 100, 0)) / 100;
  if (paid.length === 0) return { payment_status: 'pending', paid_amount, payment_date: null };
  if (paid.length < installments.length) return { payment_status: 'partial', paid_amount, payment_date: null };
  return { payment_status: 'paid', paid_amount, payment_date: paid.map((i) => i.paid_at!).sort().at(-1)! };
}

import { limitText, parseDate, parseMoney, PreparedRow, text } from './importCommon.js';

/**
 * Owner withdrawals (pró-labore) from a spreadsheet: one row per withdrawal. A row without a date takes the
 * import's default date (e.g. the first day of the month the sheet's balance puts it in).
 */
export interface WithdrawalImportRow {
  row?: number;
  date?: string;
  description?: string;
  /** Free grouping, e.g. "Empresa", "Farmácia", "Viagem" */
  category?: string;
  amount?: string | number;
  notes?: string;
}

export interface PreparedWithdrawal {
  withdrawn_on: string;
  description: string;
  category: string | null;
  amount: number;
  notes: string | null;
}

export const MAX_WITHDRAWAL_AMOUNT = 10_000_000;

export function prepareWithdrawalRow(raw: WithdrawalImportRow, defaultDate?: string): PreparedRow<PreparedWithdrawal> {
  const warnings: string[] = [];
  const warn = (w: string) => !warnings.includes(w) && warnings.push(w);

  let date: string | undefined;
  if (text(raw.date)) {
    const parsed = parseDate(raw.date);
    if (!parsed) return { warnings, error: 'date_invalid' };
    date = parsed.date;
  } else if (defaultDate) {
    date = defaultDate;
    warn('date_default');
  } else {
    return { warnings, error: 'date_missing' };
  }

  const category = text(raw.category) ? limitText(text(raw.category), 100, () => warn('truncated')) : null;
  const description = text(raw.description) || category;
  if (!description) return { warnings, error: 'description_missing' };

  if (!text(raw.amount)) return { warnings, error: 'amount_missing' };
  const amount = parseMoney(typeof raw.amount === 'number' ? raw.amount : text(raw.amount));
  if (amount === null) return { warnings, error: 'amount_invalid' };
  if (amount <= 0) return { warnings, error: 'amount_not_positive' };
  if (amount > MAX_WITHDRAWAL_AMOUNT) return { warnings, error: 'amount_too_large' };

  return {
    warnings,
    data: {
      withdrawn_on: date,
      description: limitText(description, 255, () => warn('truncated')),
      category,
      amount: Math.round(amount * 100) / 100,
      notes: text(raw.notes) || null,
    },
  };
}

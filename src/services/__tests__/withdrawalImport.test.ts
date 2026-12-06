import { describe, it, expect } from 'vitest';
import { prepareWithdrawalRow } from '../withdrawalImport.js';

describe('owner withdrawal rows (pró-labore)', () => {
  it('reads a row like the confectionery sheet', () => {
    const { data, warnings } = prepareWithdrawalRow({ date: '14/04/2026', category: 'Empresa', description: 'Distribuição de lucro', amount: '330,00' });
    expect(warnings).toEqual([]);
    expect(data).toEqual({ withdrawn_on: '2026-04-14', description: 'Distribuição de lucro', category: 'Empresa', amount: 330, notes: null });
  });

  it('a row without a date takes the default date, with a warning', () => {
    const { data, warnings } = prepareWithdrawalRow({ description: 'Distribuição de lucro', amount: 120 }, '2025-12-01');
    expect(data?.withdrawn_on).toBe('2025-12-01');
    expect(warnings).toEqual(['date_default']);
    expect(prepareWithdrawalRow({ description: 'x', amount: 1 }).error).toBe('date_missing');
  });

  it('uses the category as description when there is none, and refuses bad rows', () => {
    expect(prepareWithdrawalRow({ date: '1/1/26', category: 'Farmácia', amount: '10' }).data?.description).toBe('Farmácia');
    expect(prepareWithdrawalRow({ date: '1/1/26', amount: '10' }).error).toBe('description_missing');
    expect(prepareWithdrawalRow({ date: 'ontem', description: 'x', amount: '10' }).error).toBe('date_invalid');
    expect(prepareWithdrawalRow({ date: '1/1/26', description: 'x' }).error).toBe('amount_missing');
    expect(prepareWithdrawalRow({ date: '1/1/26', description: 'x', amount: 'abc' }).error).toBe('amount_invalid');
    expect(prepareWithdrawalRow({ date: '1/1/26', description: 'x', amount: '0' }).error).toBe('amount_not_positive');
    expect(prepareWithdrawalRow({ date: '1/1/26', description: 'x', amount: '99999999' }).error).toBe('amount_too_large');
  });
});

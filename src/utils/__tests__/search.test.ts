import { describe, it, expect } from 'vitest';
import { digitsTerm, normalizeSql, searchTerm, searchWords } from '../search.js';

describe('search helpers', () => {
  it('builds an accent- and case-free LIKE pattern', () => {
    expect(searchTerm('  José   DA ')).toBe('%jose da%');
    expect(searchTerm('Conceição')).toBe('%conceicao%');
  });

  it('escapes LIKE wildcards', () => {
    expect(searchTerm('50%_a\\b')).toBe('%50\\%\\_a\\\\b%');
  });

  it('ignores empty or non-text input', () => {
    expect(searchTerm('   ')).toBeNull();
    expect(searchTerm(undefined)).toBeNull();
    expect(searchTerm(['a'])).toBeNull();
  });

  it('splits into word patterns, at most 5', () => {
    expect(searchWords(' José  Conceição ')).toEqual(['%jose%', '%conceicao%']);
    expect(searchWords('a b c d e f')).toHaveLength(5);
    expect(searchWords('')).toEqual([]);
  });

  it('takes phone digits only from 3 digits on', () => {
    expect(digitsTerm('(45) 9 9912')).toBe('%4599912%');
    expect(digitsTerm('ana 12')).toBeNull();
  });

  it('maps the same accents in SQL as in JS', () => {
    const sql = normalizeSql('x');
    const m = sql.match(/'([^']+)', '([^']+)'/)!;
    expect(m[1]).toHaveLength(m[2].length);
    for (const [i, ch] of [...m[1]].entries()) {
      expect(ch.normalize('NFD').replace(/[̀-ͯ]/g, '')).toBe(m[2][i]);
    }
  });
});

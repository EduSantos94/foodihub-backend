import { Brackets, ObjectLiteral, SelectQueryBuilder } from 'typeorm';

/**
 * Accent- and case-insensitive text search in SQL, without the unaccent extension.
 * normalizeSql(expr) wraps a column expression; searchTerm(text) gives the LIKE pattern to compare with it.
 */
const FROM = 'ÁÀÂÃÄáàâãäÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÕÖóòôõöÚÙÛÜúùûüÇçÑñ';
const TO = 'AAAAAaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuCcNn';

export const normalizeSql = (expr: string): string => `LOWER(TRANSLATE(${expr}, '${FROM}', '${TO}'))`;

/** "José  da" -> "%jose da%", with LIKE wildcards in the text escaped. Empty text gives null. */
export function searchTerm(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const t = text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
  return t ? `%${t.replace(/[\\%_]/g, (c) => '\\' + c)}%` : null;
}

/** One LIKE pattern per word ("José Silva" -> ["%jose%", "%silva%"]), at most 5 words; every word must match. */
export function searchWords(text: unknown): string[] {
  const whole = searchTerm(text);
  if (!whole) return [];
  return whole
    .slice(1, -1)
    .split(' ')
    .filter(Boolean)
    .slice(0, 5)
    .map((w) => `%${w}%`);
}

/** Digits of a phone search ("(45) 9 9912" -> "%45999912%"), or null when there are fewer than 3. */
export function digitsTerm(text: unknown): string | null {
  const d = typeof text === 'string' ? text.replace(/\D/g, '').slice(0, 20) : '';
  return d.length >= 3 ? `%${d}%` : null;
}

/** A searchable column: a SQL text expression, or a function that builds the whole condition for a parameter name. */
export type SearchColumn = string | ((param: string) => string);

/** Read `?search=` from a request query: text or undefined. */
export const searchParam = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined);

/**
 * The standard list search: every word of `search` must appear in at least one of `columns` (accents and case
 * ignored). With `digitColumns`, a search of 3+ digits also matches those columns (phone, CNPJ...) as an alternative.
 * Does nothing for an empty search.
 */
export function applySearch<T extends ObjectLiteral>(
  qb: SelectQueryBuilder<T>,
  search: unknown,
  columns: SearchColumn[],
  digitColumns: string[] = []
): SelectQueryBuilder<T> {
  const words = searchWords(search);
  if (!words.length) return qb;
  const digits = digitColumns.length ? digitsTerm(search) : null;
  const cond = (col: SearchColumn, p: string) => (typeof col === 'string' ? `${normalizeSql(`COALESCE(${col}, '')`)} LIKE :${p}` : col(p));
  return qb.andWhere(
    new Brackets((outer) => {
      outer.where(
        new Brackets((all) => {
          words.forEach((term, i) => {
            const p = `search_w${i}`;
            all.andWhere(
              new Brackets((any) => {
                columns.forEach((col, j) => (j === 0 ? any.where(cond(col, p), { [p]: term }) : any.orWhere(cond(col, p), { [p]: term })));
              })
            );
          });
        })
      );
      if (digits) digitColumns.forEach((col) => outer.orWhere(`${col} LIKE :search_digits`, { search_digits: digits }));
    })
  );
}

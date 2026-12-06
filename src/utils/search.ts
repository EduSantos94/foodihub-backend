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

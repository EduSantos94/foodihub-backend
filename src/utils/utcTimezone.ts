/**
 * The database keeps every timestamp in UTC (`timestamp` without a time zone), and `pg`/TypeORM read and write those
 * columns in the process's local time zone. Pinning the process to UTC keeps both sides in step on any machine
 * (a developer laptop in Brasília, a host with TZ set). Brasília days are computed explicitly (salesSql.ts, period.ts).
 * Import this module first in every entry point, before anything creates a Date.
 */
process.env.TZ = 'UTC';

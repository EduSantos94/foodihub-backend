/**
 * Where to find Postgres, shared by the API (connection.ts) and the migration runner (migrate.ts).
 * - DATABASE_URL (a managed Postgres connection string, e.g. Neon) wins over DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME.
 * - SSL is on with DB_SSL=true or `sslmode=require` in the URL (managed hosts require it; the Docker setup does not).
 */
export function dbConnectionOptions(defaultHost: string) {
  const url = process.env.DATABASE_URL;
  const ssl = process.env.DB_SSL === 'true' || /[?&]sslmode=(require|verify-ca|verify-full)/.test(url ?? '');
  const where = url
    ? { url }
    : {
        host: process.env.DB_HOST || defaultHost,
        port: parseInt(process.env.DB_PORT || '5432'),
        username: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD || 'postgres',
        database: process.env.DB_NAME || 'foodihub',
      };
  return { ...where, ...(ssl ? { ssl: { rejectUnauthorized: false } } : {}) };
}

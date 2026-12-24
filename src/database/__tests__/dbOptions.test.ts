import { afterEach, describe, expect, it, vi } from 'vitest';
import { dbConnectionOptions } from '../dbOptions.js';

describe('dbConnectionOptions', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('uses DB_HOST and friends without SSL by default', () => {
    vi.stubEnv('DATABASE_URL', '');
    vi.stubEnv('DB_SSL', '');
    vi.stubEnv('DB_HOST', 'db');
    expect(dbConnectionOptions('localhost')).toMatchObject({ host: 'db', port: 5432 });
    expect(dbConnectionOptions('localhost')).not.toHaveProperty('ssl');
  });

  it('prefers DATABASE_URL and turns SSL on from sslmode=require', () => {
    vi.stubEnv('DB_SSL', '');
    vi.stubEnv('DATABASE_URL', 'postgresql://u:p@host.example/db?sslmode=require');
    expect(dbConnectionOptions('localhost')).toEqual({ url: 'postgresql://u:p@host.example/db?sslmode=require', ssl: { rejectUnauthorized: false } });
  });

  it('turns SSL on with DB_SSL=true', () => {
    vi.stubEnv('DATABASE_URL', '');
    vi.stubEnv('DB_SSL', 'true');
    expect(dbConnectionOptions('localhost')).toMatchObject({ host: expect.any(String), ssl: { rejectUnauthorized: false } });
  });
});

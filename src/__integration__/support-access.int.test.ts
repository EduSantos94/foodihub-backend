import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { RUN, createTestStore, TestStore } from './helpers.js';
import adminStoreRoutes from '../routes/admin.store.routes.js';
import adminAuditRoutes from '../routes/admin.audit.routes.js';
import productRoutes from '../routes/product.routes.js';
import { auditSupportWrites } from '../middleware/audit.js';
import { invalidateAuthCache } from '../middleware/auth.js';
import { AuthService } from '../services/AuthService.js';

describe.skipIf(!RUN)('support access: a platform admin enters another store (real database, real HTTP)', () => {
  let t: TestStore;
  let server: Server;
  let base: string;
  let storeB: string;
  let adminId: string;
  let adminToken: string;
  let plainToken: string;
  let productB: string;
  const sign = (payload: any) => (new AuthService() as any).generateToken(payload);

  const call = async (method: string, path: string, token: string, body?: any) => {
    const r = await fetch(base + path, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'int-test' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: await r.json() };
  };
  const addUser = async (storeId: string, first: string, platform: boolean) =>
    (await t.ds.query(
      `INSERT INTO users(store_id, email, password_hash, first_name, role, is_platform_admin) VALUES ($1, $2, 'x', $3, 'staff', $4) RETURNING id`,
      [storeId, `${first.toLowerCase()}-${Date.now()}@int-test.local`, first, platform]
    ))[0].id;
  const auditRows = () => t.ds.query('SELECT * FROM audit_logs WHERE store_id = $1 ORDER BY created_at, action', [storeB]);

  beforeAll(async () => {
    t = await createTestStore('support');
    storeB = (await t.ds.query("INSERT INTO stores(name, email, document) VALUES ('Doceria Fictícia', $1, $2) RETURNING id", [`sa-b-${Date.now()}@int-test.local`, String(Date.now()).slice(-14)]))[0].id;
    adminId = await addUser(t.storeId, 'Plataforma', true);
    const plainId = await addUser(t.storeId, 'Comum', false);
    adminToken = sign({ id: adminId, store_id: t.storeId, role: 'staff' });
    plainToken = sign({ id: plainId, store_id: t.storeId, role: 'admin' });
    for (const [n, total, status, ago] of [['B-1', 50, 'delivered', '1 day'], ['B-2', 99, 'cancelled', '1 hour'], ['B-3', 10, 'delivered', '40 days']] as const) {
      await t.ds.query(
        `INSERT INTO sales(store_id, sale_number, sale_date, subtotal, total_amount, status, payment_status)
         VALUES ($1, $2, NOW() AT TIME ZONE 'UTC' - $3::interval, $4, $4, $5, 'paid')`,
        [storeB, n, ago, total, status]
      );
    }
    productB = (await t.ds.query("INSERT INTO products(store_id, name, price, amount) VALUES ($1, 'Bolo da Beta', 20, 5) RETURNING id", [storeB]))[0].id;

    const app = express();
    app.use(express.json());
    app.use(auditSupportWrites);
    app.use('/api/admin/stores', adminStoreRoutes);
    app.use('/api/admin/audit-logs', adminAuditRoutes);
    app.use('/api/products', productRoutes);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server?.close();
    await t?.ds.query('DELETE FROM sales WHERE store_id = $1', [storeB]);
    await t?.ds.query('DELETE FROM stores WHERE id = $1', [storeB]);
    await t?.cleanup();
  });

  it('an ordinary user cannot enter, and with a normal token another store\'s id is still 404', async () => {
    expect((await call('POST', `/api/admin/stores/${storeB}/enter`, plainToken)).status).toBe(403);
    expect((await call('GET', `/api/products/${productB}`, plainToken)).status).toBe(404);
    expect((await call('POST', '/api/admin/stores/exit', adminToken)).status).toBe(400);
    expect((await call('POST', '/api/admin/stores/00000000-0000-4000-8000-000000000000/enter', adminToken)).status).toBe(404);
  });

  it('enters store B, sees its products, and a write there is logged with the admin as author', async () => {
    const enter = await call('POST', `/api/admin/stores/${storeB}/enter`, adminToken);
    expect(enter.status).toBe(200);
    expect(enter.body.data.user).toMatchObject({ id: adminId, role: 'admin', acting_as: { home_store_id: t.storeId, store_id: storeB, store_name: 'Doceria Fictícia' } });
    const acting = enter.body.data.access_token;

    const list = await call('GET', '/api/products', acting);
    expect(list.body.data.map((p: any) => p.id)).toEqual([productB]);

    const created = await call('POST', '/api/products', acting, { name: 'Torta de teste', price: 30 });
    expect(created.status).toBe(201);
    await new Promise((r) => setTimeout(r, 200)); // the write log is saved after the response

    const rows = await auditRows();
    expect(rows.map((r: any) => [r.action, r.entity_type, r.user_id])).toEqual([
      ['LOGIN', 'support_access', adminId],
      ['CREATE', 'products', adminId],
    ]);
    expect(rows[1].description).toBe('POST /api/products');
    expect(rows[1].new_values).toBeNull();

    const exit = await call('POST', '/api/admin/stores/exit', acting);
    expect(exit.status).toBe(200);
    expect(exit.body.data.user.acting_as).toBeUndefined();
    expect(exit.body.data.user.role).toBe('staff');
    expect((await call('GET', `/api/products/${productB}`, exit.body.data.access_token)).status).toBe(404);
    expect((await auditRows()).map((r: any) => r.action)).toContain('LOGOUT');
  });

  it('lists the stores with their numbers', async () => {
    const r = await call('GET', `/api/admin/stores?search=${encodeURIComponent('Doceria Fictícia')}`, adminToken);
    const b = r.body.data.find((s: any) => s.id === storeB);
    expect(b.stats).toMatchObject({ revenue_30d: 50, sales_30d: 1, users_count: 0 });
    expect(Date.now() - new Date(b.stats.last_sale_at).getTime()).toBeLessThan(2 * 86_400_000); // B-1, not the cancelled one
  });

  it('lists the access history of a store, newest first, with the store and the person', async () => {
    expect((await call('GET', '/api/admin/audit-logs', plainToken)).status).toBe(403);
    const r = await call('GET', `/api/admin/audit-logs?store_id=${storeB}`, adminToken);
    expect(r.body.data.map((l: any) => l.action)).toEqual(['LOGOUT', 'CREATE', 'LOGIN']);
    expect(r.body.data[0]).toMatchObject({ store_id: storeB, store_name: 'Doceria Fictícia', user_name: 'Plataforma', entity_type: 'support_access' });
    expect(r.body.pagination.total).toBe(3);
    const found = await call('GET', `/api/admin/audit-logs?store_id=${storeB}&search=${encodeURIComponent('post produtos')}`, adminToken);
    expect(found.body.data.map((l: any) => l.action)).toEqual([]);
    const byPath = await call('GET', `/api/admin/audit-logs?store_id=${storeB}&search=${encodeURIComponent('POST products')}`, adminToken);
    expect(byPath.body.data.map((l: any) => l.action)).toEqual(['CREATE']);
    expect((await call('GET', '/api/admin/audit-logs?store_id=nao-e-uuid', adminToken)).body.data).toEqual([]);
  });

  it('revoking the platform flag, or deleting the store, cuts the acting token', async () => {
    const acting = (await call('POST', `/api/admin/stores/${storeB}/enter`, adminToken)).body.data.access_token;
    await t.ds.query('UPDATE users SET is_platform_admin = false WHERE id = $1', [adminId]);
    invalidateAuthCache(adminId); // otherwise within 15 s
    expect((await call('GET', '/api/products', acting)).status).toBe(401);
    expect((await call('GET', '/api/products', adminToken)).status).toBe(200); // the normal token still works

    await t.ds.query('UPDATE users SET is_platform_admin = true WHERE id = $1', [adminId]);
    await t.ds.query('UPDATE stores SET deleted_at = NOW() WHERE id = $1', [storeB]);
    invalidateAuthCache(adminId);
    expect((await call('GET', '/api/products', acting)).status).toBe(401);
  });
});

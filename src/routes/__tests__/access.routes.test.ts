import { IMPORT_PATH } from '../../utils/importPath.js';
import { describe, it, expect, vi } from 'vitest';
import storeRoutes from '../store.routes.js';
import adminStoreRoutes from '../admin.store.routes.js';
import adminAuditRoutes from '../admin.audit.routes.js';
import { categoryRoutes } from '../category.routes.js';
import userRoutes from '../user.routes.js';
import authRoutes from '../auth.routes.js';
import { reportRoutes } from '../report.routes.js';
import { customerRoutes } from '../customer.routes.js';
import { supplierRoutes } from '../supplier.routes.js';
import { supplyRoutes } from '../supply.routes.js';
import productRoutes from '../product.routes.js';
import { purchaseRoutes } from '../purchase.routes.js';
import { saleRoutes } from '../sale.routes.js';
import { withdrawalRoutes } from '../withdrawal.routes.js';
import { receivableRoutes } from '../receivables.routes.js';
import { fixedCostRoutes } from '../fixedCost.routes.js';
import { payableRoutes } from '../payable.routes.js';

// Reads the middleware chain of each route, so a route that loses its guard fails here
type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: { name: string; handle: Function }[] } };

const routeInfo = (router: any, method: string, path: string) => {
  const layer = (router.stack as Layer[]).find((l) => l.route?.path === path && l.route.methods[method]);
  if (!layer) throw new Error(`route ${method.toUpperCase()} ${path} not found`);
  return layer.route!.stack.map((s) => s.name);
};

describe('route guards', () => {
  it('stores: everything is behind authentication', () => {
    const firstLayer = (storeRoutes as any).stack[0];
    expect(firstLayer.name).toBe('authenticateToken');
  });

  it('stores: no public create or list-all route is left', () => {
    const routes = ((storeRoutes as any).stack as Layer[]).filter((l) => l.route).map((l) => `${Object.keys(l.route!.methods)[0]} ${l.route!.path}`);
    expect(routes).not.toContain('post /');
    expect(routes.sort()).toEqual(['get /', 'get /:id', 'put /:id'].sort());
  });

  it('stores: /:id routes only reach the own store; editing needs admin; deactivate/delete are gone', () => {
    expect(routeInfo(storeRoutes, 'get', '/:id')).toContain('requireOwnStore');
    const chain = routeInfo(storeRoutes, 'put', '/:id');
    expect(chain).toContain('requireOwnStore');
    expect(chain.length).toBeGreaterThanOrEqual(3); // requireOwnStore + authorizeRole(admin) + handler
  });

  it('admin stores: everything needs login and the platform administrator flag', () => {
    const [first, second] = (adminStoreRoutes as any).stack;
    expect(first.name).toBe('authenticateToken');
    expect(second.name).toBe('requirePlatformAdmin');
    const routes = ((adminStoreRoutes as any).stack as Layer[]).filter((l) => l.route).map((l) => `${Object.keys(l.route!.methods)[0]} ${l.route!.path}`);
    expect(routes.sort()).toEqual(
      ['delete /:id', 'get /', 'patch /:id/activate', 'patch /:id/deactivate', 'post /:id/enter', 'post /exit', 'put /:id'].sort()
    );
  });

  it('admin audit logs: login and the platform administrator flag, read only', () => {
    const [first, second] = (adminAuditRoutes as any).stack;
    expect(first.name).toBe('authenticateToken');
    expect(second.name).toBe('requirePlatformAdmin');
    const routes = ((adminAuditRoutes as any).stack as Layer[]).filter((l) => l.route).map((l) => `${Object.keys(l.route!.methods)[0]} ${l.route!.path}`);
    expect(routes).toEqual(['get /']);
  });

  it('admin stores: entering and leaving a store sit behind the same guards, /exit before the /:id routes', () => {
    expect(routeInfo(adminStoreRoutes, 'post', '/:id/enter').length).toBe(1); // only the handler: guards are router-level
    expect(routeInfo(adminStoreRoutes, 'post', '/exit').length).toBe(1);
    const paths = ((adminStoreRoutes as any).stack as Layer[]).filter((l) => l.route).map((l) => l.route!.path);
    expect(paths.indexOf('/exit')).toBeLessThan(paths.findIndex((p) => p.startsWith('/:id')));
  });

  it('categories: reads for everyone, writes need a role check', () => {
    expect(routeInfo(categoryRoutes, 'get', '/').length).toBe(1);
    for (const [method, path] of [['post', '/'], ['put', '/:id'], ['delete', '/:id']] as const) {
      expect(routeInfo(categoryRoutes, method, path).length).toBe(2); // role guard + handler
    }
  });

  it('users: every route is behind authentication and nothing is public', () => {
    expect((userRoutes as any).stack[0].name).toBe('authenticateToken');
    const routes = ((userRoutes as any).stack as Layer[]).filter((l) => l.route).map((l) => `${Object.keys(l.route!.methods)[0]} ${l.route!.path}`);
    expect(routes.sort()).toEqual(['get /', 'get /:id', 'patch /:id/deactivate', 'post /', 'post /:id/change-password', 'put /:id'].sort());
  });

  it('users: creating, listing and deactivating need a role check', () => {
    expect(routeInfo(userRoutes, 'post', '/').length).toBe(2);
    expect(routeInfo(userRoutes, 'get', '/').length).toBe(2);
    expect(routeInfo(userRoutes, 'patch', '/:id/deactivate').length).toBe(2);
  });

  it('auth: login and register are rate limited, and the only other public route is /config', () => {
    const routes = ((authRoutes as any).stack as Layer[]).filter((l) => l.route).map((l) => `${Object.keys(l.route!.methods)[0]} ${l.route!.path}`);
    expect(routes.sort()).toEqual(['get /config', 'post /login', 'post /register']);
    expect(routeInfo(authRoutes, 'post', '/login').length).toBe(3); // per-IP limiter, per-account limiter, handler
    expect(routeInfo(authRoutes, 'post', '/register').length).toBe(3); // registration switch, limiter, handler
  });

  it('reports: login plus admin/manager role check on everything', () => {
    const [first, second] = (reportRoutes as any).stack;
    expect(first.name).toBe('authenticateToken');
    expect(second.name).toBeTruthy(); // authorizeRole('admin', 'manager')
    expect(routeInfo(reportRoutes, 'get', '/overview').length).toBe(1);
    expect(routeInfo(reportRoutes, 'get', '/profit').length).toBe(1);
  });

  it('customers: the spreadsheet import needs admin/manager and reads its own body after login', () => {
    expect((customerRoutes as any).stack[0].name).toBe('authenticateToken');
    const chain = routeInfo(customerRoutes, 'post', '/import');
    expect(chain.length).toBe(3); // role check + bigger json parser + handler
    expect(chain[1]).toBe('jsonParser');
  });

  it('auth: sign-up goes through the registration switch before the rate limit; /config is public', () => {
    expect(routeInfo(authRoutes, 'post', '/register')[0]).toBe('requireRegistrationOpen');
    expect(routeInfo(authRoutes, 'get', '/config').length).toBe(1);
  });

  it.each([
    ['suppliers', supplierRoutes],
    ['supplies', supplyRoutes],
    ['products', productRoutes],
  ])('%s: the spreadsheet import needs admin/manager and reads its own body after login', (_name, router) => {
    expect((router as any).stack[0].name).toBe('authenticateToken');
    const chain = routeInfo(router, 'post', '/import');
    expect(chain.length).toBe(3); // role check + bigger json parser + handler
    expect(chain[1]).toBe('jsonParser');
  });

  it('products: the recipe ("ficha técnica") needs login, like editing the product', () => {
    expect((productRoutes as any).stack[0].name).toBe('authenticateToken');
    expect(routeInfo(productRoutes, 'get', '/:id/recipe').length).toBe(1);
    expect(routeInfo(productRoutes, 'put', '/:id/recipe').length).toBe(1);
  });

  it('products: the price tiers ("atacado") need login, like the recipe', () => {
    expect(routeInfo(productRoutes, 'get', '/:id/price-tiers').length).toBe(1);
    expect(routeInfo(productRoutes, 'put', '/:id/price-tiers').length).toBe(1);
  });

  it('products: registering a production needs login only (staff produces too)', () => {
    expect(routeInfo(productRoutes, 'post', '/:id/production').length).toBe(1);
  });

  it.each([
    ['purchases', purchaseRoutes],
    ['sales', saleRoutes],
  ])('%s: the history import and its undo are admin/manager only', (_name, router) => {
    expect((router as any).stack[0].name).toBe('authenticateToken');
    const imp = routeInfo(router, 'post', '/import-history');
    expect(imp.length).toBe(3); // role check + bigger json parser + handler
    expect(imp[1]).toBe('jsonParser');
    expect(routeInfo(router, 'delete', '/import-history/:batchId').length).toBe(2); // role check + handler
  });

  it('sales: the aiqfome orders import is admin/manager only and reads its own body after login', () => {
    const chain = routeInfo(saleRoutes, 'post', '/import-aiqfome');
    expect(chain.length).toBe(3); // role check + bigger json parser + handler
    expect(chain[1]).toBe('jsonParser');
  });

  it('sales: correcting an aiqfome order, its items and its customer need admin/manager', () => {
    for (const path of ['/:id/aiqfome', '/:id/items', '/:id/customer']) {
      expect(routeInfo(saleRoutes, 'put', path).length).toBe(2); // role check + handler
    }
  });

  it('withdrawals (pró-labore): everything needs login and admin/manager; the import reads its own body', () => {
    const [first, second] = (withdrawalRoutes as any).stack;
    expect(first.name).toBe('authenticateToken');
    expect(second.route).toBeUndefined(); // router-level role check, before any route
    expect(second.name).not.toBe('jsonParser');
    const imp = routeInfo(withdrawalRoutes, 'post', '/import');
    expect(imp[0]).toBe('jsonParser');
    expect(IMPORT_PATH.test('/api/withdrawals/import')).toBe(true);
  });

  it('receivables: everything needs login and admin/manager', () => {
    const [first, second] = (receivableRoutes as any).stack;
    expect(first.name).toBe('authenticateToken');
    expect(second.route).toBeUndefined(); // router-level role check, before any route
    const allowed = (role: string) => {
      const next = vi.fn();
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
      second.handle({ user: { role } }, res, next);
      return next.mock.calls.length === 1;
    };
    expect([allowed('admin'), allowed('manager'), allowed('staff')]).toEqual([true, true, false]);
    const routes = ((receivableRoutes as any).stack as Layer[]).filter((l) => l.route).map((l) => `${Object.keys(l.route!.methods)[0]} ${l.route!.path}`);
    expect(routes.sort()).toEqual(
      ['get /', 'get /aiqfome-weeks', 'post /aiqfome-payouts', 'put /aiqfome-payouts/:id', 'delete /aiqfome-payouts/:id'].sort()
    );
  });

  it('purchases: marking an installment paid needs login only, like marking the purchase paid', () => {
    expect((purchaseRoutes as any).stack[0].name).toBe('authenticateToken');
    expect(routeInfo(purchaseRoutes, 'patch', '/:purchaseId/installments/:id').length).toBe(1);
    expect(routeInfo(purchaseRoutes, 'put', '/:id').length).toBe(1);
  });

  it('payables (contas a pagar): everything needs login and admin/manager', () => {
    const [first, second] = (payableRoutes as any).stack;
    expect(first.name).toBe('authenticateToken');
    expect(second.route).toBeUndefined(); // router-level role check, before any route
    const allowed = (role: string) => {
      const next = vi.fn();
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
      second.handle({ user: { role } }, res, next);
      return next.mock.calls.length === 1;
    };
    expect([allowed('admin'), allowed('manager'), allowed('staff')]).toEqual([true, true, false]);
    const routes = ((payableRoutes as any).stack as Layer[]).filter((l) => l.route).map((l) => `${Object.keys(l.route!.methods)[0]} ${l.route!.path}`);
    expect(routes).toEqual(['get /']);
  });

  it('fixed costs: everything needs login and admin/manager', () => {
    const [first, second] = (fixedCostRoutes as any).stack;
    expect(first.name).toBe('authenticateToken');
    expect(second.route).toBeUndefined(); // router-level role check, before any route
    const allowed = (role: string) => {
      const next = vi.fn();
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
      second.handle({ user: { role } }, res, next);
      return next.mock.calls.length === 1;
    };
    expect([allowed('admin'), allowed('manager'), allowed('staff')]).toEqual([true, true, false]);
    const routes = ((fixedCostRoutes as any).stack as Layer[]).filter((l) => l.route).map((l) => `${Object.keys(l.route!.methods)[0]} ${l.route!.path}`);
    expect(routes.sort()).toEqual(['get /', 'post /', 'put /:id', 'delete /:id'].sort());
  });

  it('server: only the import routes skip the global 100kb body parser', () => {
    for (const p of ['/api/customers/import', '/api/sales/import-history', '/api/sales/import-aiqfome']) expect(IMPORT_PATH.test(p)).toBe(true);
    for (const p of ['/api/sales', '/api/sales/import-aiqfome/x', '/api/sales/123', '/auth/login', '/api/sales/import-Aiqfome']) {
      expect(IMPORT_PATH.test(p)).toBe(false);
    }
  });
});

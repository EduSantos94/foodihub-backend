import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { auditSupportWrites, recordAudit } from '../audit.js';
import { createDataSource } from '../../database/connection.js';

vi.mock('../../database/connection.js', () => ({ createDataSource: vi.fn() }));

const STORE_B = '11111111-1111-4111-8111-111111111111';
const SALE = '22222222-2222-4222-8222-222222222222';
const acting = { id: 'admin-1', store_id: STORE_B, acting_as: { home_store_id: 'home', store_id: STORE_B } };

describe('auditSupportWrites', () => {
  const save = vi.fn(async (x) => x);

  beforeEach(() => {
    vi.clearAllMocks();
    (createDataSource as any).mockResolvedValue({ getRepository: () => ({ create: (x: any) => x, save }) });
  });

  /** Runs the middleware, lets the router set req.user, ends the response with `status`. */
  const run = async (method: string, url: string, status: number, user: any = acting) => {
    const req: any = { method, originalUrl: url, ip: '10.0.0.1', get: () => 'test-agent', body: { phone: '45999990000' } };
    const res: any = Object.assign(new EventEmitter(), { statusCode: status });
    const next = vi.fn();
    auditSupportWrites(req, res, next);
    req.user = user;
    res.emit('finish');
    await new Promise((r) => setImmediate(r));
    return next;
  };

  it('logs a 2xx write made with an acting token: action by method, entity from the path, never the body', async () => {
    expect(await run('PUT', `/api/sales/${SALE}/items?x=1`, 200)).toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);
    const row = save.mock.calls[0][0];
    expect(row).toEqual({
      store_id: STORE_B, user_id: 'admin-1', ip_address: '10.0.0.1', user_agent: 'test-agent',
      action: 'UPDATE', entity_type: 'sales', entity_id: SALE, description: `PUT /api/sales/${SALE}/items`,
    });
    await run('POST', '/api/products', 201);
    await run('DELETE', `/api/admin/stores/${SALE}`, 200);
    expect(save.mock.calls.slice(1).map((c) => [c[0].action, c[0].entity_type, c[0].entity_id])).toEqual([
      ['CREATE', 'products', undefined],
      ['DELETE', 'stores', SALE],
    ]);
  });

  it('ignores reads, failed writes, normal tokens and the enter/exit routes (logged by the controller)', async () => {
    await run('GET', '/api/sales', 200);
    await run('POST', '/api/sales', 400);
    await run('POST', '/api/sales', 201, { id: 'u1', store_id: 'home' });
    await run('POST', `/api/admin/stores/${STORE_B}/enter`, 200);
    await run('POST', '/api/admin/stores/exit', 200);
    expect(save).not.toHaveBeenCalled();
  });

  it('never throws when the log cannot be written', async () => {
    save.mockRejectedValueOnce(new Error('db down'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(recordAudit({ user: acting, ip: 'x', get: () => undefined } as any, { action: 'LOGIN' as any, entity_type: 'support_access' })).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

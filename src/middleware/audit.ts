import { Request, Response, NextFunction } from 'express';
import { createDataSource } from '../database/connection.js';
import { AuditLogModel, AuditAction } from '../database/models/AuditLogModel.js';
import { AuditLogQueries } from '../database/queries/AuditLogQueries.js';
import { isUuid } from '../utils/uuid.js';

const WRITE_ACTIONS: Record<string, AuditAction> = {
  POST: AuditAction.CREATE,
  PUT: AuditAction.UPDATE,
  PATCH: AuditAction.UPDATE,
  DELETE: AuditAction.DELETE,
};
// Entering and leaving a store are logged by the controller, as LOGIN and LOGOUT
const SUPPORT_ACCESS_PATH = /^\/api\/admin\/stores\/(exit|[^/]+\/enter)\/?$/;

/** Writes one audit_logs row for the logged user, in their token's store. Never throws: a failed log must not fail the request. */
export async function recordAudit(req: Request, entry: Partial<AuditLogModel>): Promise<void> {
  try {
    const user = (req as any).user;
    const ds = await createDataSource();
    await new AuditLogQueries(ds.getRepository(AuditLogModel)).create({
      store_id: user.store_id,
      user_id: user.id,
      ip_address: req.ip,
      user_agent: req.get('user-agent'),
      ...entry,
    });
  } catch (error) {
    console.error('Failed to write audit log:', error instanceof Error ? error.message : error);
  }
}

/**
 * Support access: each successful write made with an acting token (`acting_as`) is logged as method + path.
 * The body is never stored, since it may hold customers' personal data. Mounted once before the routers:
 * `req.user` is read when the response ends, after the router's authenticateToken has set it.
 */
export const auditSupportWrites = (req: Request, res: Response, next: NextFunction) => {
  const action = WRITE_ACTIONS[req.method];
  if (action) {
    res.on('finish', () => {
      const path = req.originalUrl.split('?')[0];
      if (!(req as any).user?.acting_as || res.statusCode < 200 || res.statusCode >= 300 || SUPPORT_ACCESS_PATH.test(path)) return;
      const segments = path.split('/').filter((s) => s && s !== 'api' && s !== 'admin');
      void recordAudit(req, {
        action,
        entity_type: (segments[0] ?? 'unknown').slice(0, 100),
        entity_id: segments.find((s) => isUuid(s)),
        description: `${req.method} ${path}`,
      });
    });
  }
  next();
};

import { Router, type Request, type Response } from 'express';
import { Role } from '@prisma/client';
import { authenticate } from '../../middleware/authenticate';
import { requireRole } from '../../middleware/authorize';
import { validate } from '../../middleware/validate';
import { contextFrom } from '../../lib/context';
import { sendData, validatedQuery } from '../../lib/http';
import { listAuditLogs } from './audit.service';
import { listAuditLogsQuery, type ListAuditLogsQuery } from './audit.schemas';

/** GET /audit-logs: read-only. There is deliberately no write, edit or delete endpoint. */
async function list(req: Request, res: Response): Promise<void> {
  const query = validatedQuery<ListAuditLogsQuery>(req);
  const { items, total } = await listAuditLogs(contextFrom(req), query);
  sendData(res, items, 200, { page: query.page, pageSize: query.pageSize, total });
}

export const auditRouter = Router();
auditRouter.get('/', authenticate, requireRole(Role.SUPER_ADMIN, Role.BRANCH_ADMIN), validate({ query: listAuditLogsQuery }), list);

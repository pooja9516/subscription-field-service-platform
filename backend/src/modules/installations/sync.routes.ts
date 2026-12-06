import { Router, type Request, type Response } from 'express';
import { Role } from '@prisma/client';
import { authenticate } from '../../middleware/authenticate';
import { requireRole } from '../../middleware/authorize';
import { validate } from '../../middleware/validate';
import { contextFrom } from '../../lib/context';
import { sendData } from '../../lib/http';
import { syncInstallationUpdates } from './sync.service';
import { syncBody, type SyncInput } from './installations.schemas';

/**
 * POST /sync/installation-updates (engineer). Always 200 with one result per
 * update; see sync.service.ts for the device contract.
 */
async function sync(req: Request, res: Response): Promise<void> {
  sendData(res, await syncInstallationUpdates(contextFrom(req), req.body as SyncInput));
}

export const syncRouter = Router();
syncRouter.post('/installation-updates', authenticate, requireRole(Role.FIELD_ENGINEER), validate({ body: syncBody }), sync);

import { Router, type Request, type Response } from 'express';
import { Role } from '@prisma/client';
import { authenticate } from '../../middleware/authenticate';
import { requireRole } from '../../middleware/authorize';
import { validate } from '../../middleware/validate';
import { contextFrom } from '../../lib/context';
import { sendData, validatedQuery } from '../../lib/http';
import * as overrides from './overrides.service';
import {
  approveOverrideBody,
  createOverrideBody,
  listOverridesQuery,
  overrideParams,
  rejectOverrideBody,
  type ApproveOverrideInput,
  type CreateOverrideInput,
  type ListOverridesQuery,
  type RejectOverrideInput,
} from './overrides.schemas';

const office = requireRole(Role.SUPER_ADMIN, Role.BRANCH_ADMIN);
const superAdmin = requireRole(Role.SUPER_ADMIN); // assumption A3: only Super Admin decides
const id = (req: Request) => req.params.id as string;

const controller = {
  async create(req: Request, res: Response) {
    sendData(res, await overrides.requestOverride(contextFrom(req), req.body as CreateOverrideInput), 201);
  },
  async list(req: Request, res: Response) {
    const query = validatedQuery<ListOverridesQuery>(req);
    const { items, total } = await overrides.listOverrides(contextFrom(req), query);
    sendData(res, items, 200, { page: query.page, pageSize: query.pageSize, total });
  },
  async getById(req: Request, res: Response) {
    sendData(res, await overrides.getOverride(contextFrom(req), id(req)));
  },
  async approve(req: Request, res: Response) {
    sendData(res, await overrides.approveOverride(contextFrom(req), id(req), req.body as ApproveOverrideInput));
  },
  async reject(req: Request, res: Response) {
    sendData(res, await overrides.rejectOverride(contextFrom(req), id(req), req.body as RejectOverrideInput));
  },
};

export const overridesRouter = Router();
overridesRouter.use(authenticate);
overridesRouter.post('/', office, validate({ body: createOverrideBody }), controller.create);
overridesRouter.get('/', office, validate({ query: listOverridesQuery }), controller.list);
overridesRouter.get('/:id', office, validate({ params: overrideParams }), controller.getById);
overridesRouter.post('/:id/approve', superAdmin, validate({ params: overrideParams, body: approveOverrideBody }), controller.approve);
overridesRouter.post('/:id/reject', superAdmin, validate({ params: overrideParams, body: rejectOverrideBody }), controller.reject);

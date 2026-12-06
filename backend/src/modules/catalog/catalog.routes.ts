import { Router } from 'express';
import { Role } from '@prisma/client';
import { authenticate } from '../../middleware/authenticate';
import { requireRole } from '../../middleware/authorize';
import { validate } from '../../middleware/validate';
import * as controller from './catalog.controller';
import {
  createPlanBody,
  createServiceBody,
  idParams,
  listPlansQuery,
  listServicesQuery,
  updatePlanBody,
  updateServiceBody,
} from './catalog.schemas';

const superAdmin = requireRole(Role.SUPER_ADMIN);

// Reading is open to every authenticated role; the service limits non-admins to active items.
export const servicesRouter = Router();
servicesRouter.use(authenticate);
servicesRouter.get('/', validate({ query: listServicesQuery }), controller.listServices);
servicesRouter.get('/:id', validate({ params: idParams }), controller.getService);
servicesRouter.post('/', superAdmin, validate({ body: createServiceBody }), controller.createService);
servicesRouter.patch('/:id', superAdmin, validate({ params: idParams, body: updateServiceBody }), controller.updateService);

export const plansRouter = Router();
plansRouter.use(authenticate);
plansRouter.get('/', validate({ query: listPlansQuery }), controller.listPlans);
plansRouter.get('/:id', validate({ params: idParams }), controller.getPlan);
plansRouter.post('/', superAdmin, validate({ body: createPlanBody }), controller.createPlan);
plansRouter.patch('/:id', superAdmin, validate({ params: idParams, body: updatePlanBody }), controller.updatePlan);

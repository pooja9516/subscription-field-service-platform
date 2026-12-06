import { Router } from 'express';
import { Role } from '@prisma/client';
import { authenticate } from '../../middleware/authenticate';
import { requireRole } from '../../middleware/authorize';
import { validate } from '../../middleware/validate';
import * as controller from './subscriptions.controller';
import {
  cancelSubscriptionBody,
  createSubscriptionBody,
  listSubscriptionsQuery,
  subscriptionParams,
} from './subscriptions.schemas';

export const subscriptionsRouter = Router();

const officeOrCustomer = requireRole(Role.SUPER_ADMIN, Role.BRANCH_ADMIN, Role.CUSTOMER);

subscriptionsRouter.use(authenticate);

subscriptionsRouter.post('/', officeOrCustomer, validate({ body: createSubscriptionBody }), controller.purchase);
subscriptionsRouter.get('/', officeOrCustomer, validate({ query: listSubscriptionsQuery }), controller.list);
// Registered before '/:id' routes so "expire-due" is never parsed as an id.
subscriptionsRouter.post('/expire-due', requireRole(Role.SUPER_ADMIN), controller.expireDue);
subscriptionsRouter.get('/:id', officeOrCustomer, validate({ params: subscriptionParams }), controller.getById);
subscriptionsRouter.post(
  '/:id/cancel',
  officeOrCustomer,
  validate({ params: subscriptionParams, body: cancelSubscriptionBody }),
  controller.cancel,
);

import express, { Router } from 'express';
import { Role } from '@prisma/client';
import { authenticate } from '../../middleware/authenticate';
import { requireRole } from '../../middleware/authorize';
import { validate } from '../../middleware/validate';
import * as controller from './webhooks.controller';
import { idParams, simulateBody } from './webhooks.schemas';

/**
 * Mounted in app.ts BEFORE express.json(): the signature is computed over the
 * exact bytes the provider sent, so we must keep the raw body.
 */
export const webhooksRouter = Router();
webhooksRouter.post('/payments', express.raw({ type: 'application/json', limit: '100kb' }), controller.paymentWebhook);

/** Demo-only router, mounted only when ENABLE_PAYMENT_SIMULATOR=true (see routes.ts). */
export const mockPaymentSimulatorRouter = Router();
mockPaymentSimulatorRouter.post(
  '/:id/simulate',
  authenticate,
  requireRole(Role.SUPER_ADMIN, Role.BRANCH_ADMIN, Role.CUSTOMER),
  validate({ params: idParams, body: simulateBody }),
  controller.simulate,
);

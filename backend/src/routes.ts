import { Router } from 'express';
import { healthRouter } from './modules/health/health.routes';
import { authRouter } from './modules/auth/auth.routes';
import { usersRouter } from './modules/users/users.routes';
import { branchesRouter } from './modules/branches/branches.routes';
import { customersRouter } from './modules/customers/customers.routes';
import { plansRouter, servicesRouter } from './modules/catalog/catalog.routes';
import { subscriptionsRouter } from './modules/subscriptions/subscriptions.routes';
import { invoicesRouter, paymentsRouter } from './modules/billing/billing.routes';
import { mockPaymentSimulatorRouter } from './modules/webhooks/webhooks.routes';
import { installationJobsRouter } from './modules/installations/installations.routes';
import { syncRouter } from './modules/installations/sync.routes';
import { overridesRouter } from './modules/activation/overrides.routes';
import { auditRouter } from './modules/audit/audit.routes';
import { env } from './config/env';

export const apiRouter = Router();

apiRouter.use('/health', healthRouter);
apiRouter.use('/auth', authRouter);
apiRouter.use('/users', usersRouter);
apiRouter.use('/branches', branchesRouter);
apiRouter.use('/customers', customersRouter);
apiRouter.use('/services', servicesRouter);
apiRouter.use('/plans', plansRouter);
apiRouter.use('/subscriptions', subscriptionsRouter);
apiRouter.use('/invoices', invoicesRouter);
apiRouter.use('/payments', paymentsRouter);
apiRouter.use('/installation-jobs', installationJobsRouter);
apiRouter.use('/sync', syncRouter);
apiRouter.use('/activation-overrides', overridesRouter);
apiRouter.use('/audit-logs', auditRouter);
// (/webhooks is mounted in app.ts, before the JSON body parser.)

// Demo-only: lets the UI make the mock provider send real signed webhooks.
if (env.ENABLE_PAYMENT_SIMULATOR && env.PAYMENT_PROVIDER === 'mock') {
  apiRouter.use('/dev/mock-payments', mockPaymentSimulatorRouter);
}

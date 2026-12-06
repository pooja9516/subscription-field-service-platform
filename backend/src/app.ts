import express, { type Express } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { env } from './config/env';
import { requestId } from './middleware/request-id';
import { requestLogger } from './middleware/request-logger';
import { errorHandler, notFound } from './middleware/error-handler';
import { apiRouter } from './routes';
import { webhooksRouter } from './modules/webhooks/webhooks.routes';
import swaggerUi from 'swagger-ui-express';
import { buildOpenApiDocument } from './docs/openapi';

/**
 * Builds the Express application without starting a server, so tests can
 * exercise it in-process with Supertest.
 */
export function createApp(): Express {
  const app = express();

  app.disable('x-powered-by');
  // Only trust X-Forwarded-For when we are actually behind a known proxy;
  // otherwise a client could spoof its IP and bypass the login rate limit.
  app.set('trust proxy', env.TRUST_PROXY);

  // Order matters: id first so every later log line and error carries it.
  app.use(requestId);
  app.use(requestLogger);
  app.use(helmet());
  app.use(cors({ origin: env.CORS_ORIGINS }));

  // Webhooks need the *raw* body for signature verification, so they are mounted
  // BEFORE express.json() (which would consume and re-shape the bytes).
  app.use('/api/v1/webhooks', webhooksRouter);
  app.use(express.json({ limit: '100kb' }));

  app.use('/api/v1', apiRouter);

  const openApi = buildOpenApiDocument();
  app.get('/api/docs/openapi.json', (_req, res) => {
    res.json(openApi);
  });
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openApi, { customSiteTitle: 'Field Service API docs' }));

  app.use(notFound);
  app.use(errorHandler);

  return app;
}

import { Router } from 'express';
import { prisma } from '../../lib/prisma';
import { logger } from '../../lib/logger';

export const healthRouter = Router();

/**
 * Liveness: the process is up and able to serve HTTP.
 * Kept dependency-free so a slow database never makes the orchestrator
 * restart an otherwise healthy process.
 */
healthRouter.get('/', (_req, res) => {
  res.json({ data: { status: 'ok', uptimeSeconds: Math.round(process.uptime()) } });
});

/**
 * Readiness: the process can do useful work (database reachable).
 * Used by Docker/Compose health checks and load balancers.
 */
healthRouter.get('/ready', async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ data: { status: 'ready', database: 'up' } });
  } catch (err) {
    logger.error({ err, requestId: req.id }, 'readiness check failed');
    res.status(503).json({
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'Service not ready',
        details: { database: 'down' },
        requestId: req.id,
      },
    });
  }
});

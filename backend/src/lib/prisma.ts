import { PrismaClient } from '@prisma/client';
import { logger } from './logger';

/**
 * Single shared Prisma client (one connection pool per process).
 * Query errors are not logged here: they are thrown to the caller and logged
 * once by whoever handles them (central error handler, readiness check).
 */
export const prisma = new PrismaClient({
  log: [{ emit: 'event', level: 'warn' }],
});

prisma.$on('warn', (e) => logger.warn({ prisma: e.message }, 'prisma warning'));

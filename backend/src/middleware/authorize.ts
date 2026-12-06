import type { RequestHandler } from 'express';
import type { Role } from '@prisma/client';
import { ForbiddenError, UnauthenticatedError } from '../lib/errors';

/**
 * Route-level role check (RBAC layer 1). Must run after `authenticate`.
 * Resource-level scope (own branch, own customer record, own assigned jobs)
 * is RBAC layer 2 and is enforced inside each service.
 */
export function requireRole(...allowed: [Role, ...Role[]]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) throw new UnauthenticatedError();
    if (!allowed.includes(req.user.role)) throw new ForbiddenError();
    next();
  };
}

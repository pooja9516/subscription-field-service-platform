import type { Request } from 'express';
import type { AuthUser } from '../types/express';
import { UnauthenticatedError } from './errors';

/**
 * What a service needs to know about the caller. Services receive this plain
 * object instead of the Express request, so they stay HTTP-independent and
 * unit-testable.
 */
export interface RequestContext {
  actor: AuthUser;
  requestId: string;
}

export function contextFrom(req: Request): RequestContext {
  if (!req.user) throw new UnauthenticatedError();
  return { actor: req.user, requestId: req.id };
}

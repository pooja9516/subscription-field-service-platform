import type { RequestHandler } from 'express';
import { prisma } from '../lib/prisma';
import { verifyAccessToken } from '../lib/jwt';
import { UnauthenticatedError } from '../lib/errors';

/**
 * Verifies the Bearer token, then loads the user from the database.
 *
 * Why the DB lookup on every request? The token only proves *who* the caller is.
 * Role, branch and active status are read fresh, so a deactivated user or a
 * changed role takes effect immediately instead of when the token expires.
 * It is one primary-key lookup per request.
 */
export const authenticate: RequestHandler = async (req, _res, next) => {
  const header = req.header('authorization');
  const match = header?.match(/^Bearer ([A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+)$/);
  if (!match?.[1]) throw new UnauthenticatedError();

  const payload = verifyAccessToken(match[1]);

  const user = await prisma.user.findUnique({
    where: { id: payload.sub },
    select: { id: true, role: true, branchId: true, isActive: true },
  });
  if (!user || !user.isActive) throw new UnauthenticatedError('Invalid or expired token');

  req.user = { id: user.id, role: user.role, branchId: user.branchId };
  next();
};

import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { Role } from '@prisma/client';
import { env } from '../config/env';
import { UnauthenticatedError } from './errors';

const ALGORITHM = 'HS256' as const;

const accessTokenPayload = z.object({
  sub: z.uuid(),
  role: z.enum(Role),
});

export type AccessTokenPayload = z.infer<typeof accessTokenPayload>;

export function signAccessToken(payload: AccessTokenPayload): string {
  return jwt.sign({ role: payload.role }, env.JWT_SECRET, {
    algorithm: ALGORITHM,
    subject: payload.sub,
    expiresIn: env.JWT_EXPIRES_IN_SECONDS,
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
  });
}

/**
 * Verifies signature, expiry, issuer and audience. The algorithm is pinned so a
 * token claiming `alg: none` (or any other algorithm) is rejected.
 * Every failure becomes the same generic 401: the client is never told *why*.
 */
export function verifyAccessToken(token: string): AccessTokenPayload {
  let decoded: unknown;
  try {
    decoded = jwt.verify(token, env.JWT_SECRET, {
      algorithms: [ALGORITHM],
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
    });
  } catch {
    throw new UnauthenticatedError('Invalid or expired token');
  }
  const parsed = accessTokenPayload.safeParse(decoded);
  if (!parsed.success) throw new UnauthenticatedError('Invalid or expired token');
  return parsed.data;
}

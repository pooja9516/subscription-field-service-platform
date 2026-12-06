import type { Role } from '@prisma/client';

/** The authenticated caller, loaded fresh from the database on every request. */
export interface AuthUser {
  id: string;
  role: Role;
  branchId: string | null;
}

declare global {
  namespace Express {
    interface Request {
      /** Correlation id for logs and error responses (X-Request-Id). */
      id: string;
      /** Set by the `authenticate` middleware. */
      user?: AuthUser;
    }
  }
}

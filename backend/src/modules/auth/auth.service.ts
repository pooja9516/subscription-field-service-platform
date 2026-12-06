import { Role } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { env } from '../../config/env';
import { logger } from '../../lib/logger';
import type { RequestContext } from '../../lib/context';
import { hashPassword, verifyPassword } from '../../lib/password';
import { signAccessToken } from '../../lib/jwt';
import { isUniqueViolation } from '../../lib/prisma-errors';
import { BadRequestError, BusinessRuleError, ConflictError, NotFoundError, UnauthenticatedError } from '../../lib/errors';
import { recordAudit } from '../audit/audit.service';
import { publicUserSelect, type PublicUser } from '../users/users.schemas';
import type { ChangePasswordInput, LoginInput, RegisterInput } from './auth.schemas';

export interface AuthResult {
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  user: PublicUser;
}

function issueToken(user: PublicUser): AuthResult {
  return {
    accessToken: signAccessToken({ sub: user.id, role: user.role }),
    tokenType: 'Bearer',
    expiresIn: env.JWT_EXPIRES_IN_SECONDS,
    user,
  };
}

/**
 * Customer self-registration: the login (users) and the customer profile
 * (customers) are created in ONE transaction, so there is never a login without
 * a customer record or vice versa.
 */
export async function register(input: RegisterInput, requestId: string): Promise<AuthResult> {
  const passwordHash = await hashPassword(input.password);
  try {
    const user = await prisma.$transaction(async (tx) => {
      const branch = await tx.branch.findUnique({ where: { id: input.branchId }, select: { isActive: true } });
      if (!branch || !branch.isActive) throw new BusinessRuleError('Branch does not exist or is inactive');

      const created = await tx.user.create({
        data: {
          email: input.email,
          passwordHash,
          fullName: input.fullName,
          phone: input.phone ?? null,
          role: Role.CUSTOMER,
          customer: {
            create: {
              branchId: input.branchId,
              fullName: input.fullName,
              email: input.email,
              phone: input.phone ?? null,
            },
          },
        },
        select: { ...publicUserSelect, customer: { select: { id: true } } },
      });

      await recordAudit(tx, {
        actor: { id: created.id, role: Role.CUSTOMER },
        action: 'customer.registered',
        entityType: 'customer',
        entityId: created.customer!.id,
        branchId: input.branchId,
        metadata: { userId: created.id },
        requestId,
      });

      const { customer: _customer, ...publicUser } = created;
      return publicUser;
    });
    return issueToken(user);
  } catch (err) {
    if (isUniqueViolation(err, 'email')) throw new ConflictError('An account with this email already exists');
    throw err;
  }
}

// A real bcrypt hash of a random value, computed once. Used when the email is
// unknown so that "no such user" takes as long as "wrong password"; otherwise
// response timing would reveal which emails are registered.
let dummyHash: Promise<string> | undefined;
const getDummyHash = () => (dummyHash ??= hashPassword(`dummy-${Math.random()}`));

export async function login(input: LoginInput, requestId: string): Promise<AuthResult> {
  const user = await prisma.user.findUnique({
    where: { email: input.email },
    select: { ...publicUserSelect, passwordHash: true },
  });

  const passwordOk = await verifyPassword(input.password, user?.passwordHash ?? (await getDummyHash()));

  if (!user || !passwordOk || !user.isActive) {
    // One generic message for every failure reason; the reason goes to the log only.
    const reason = !user ? 'unknown_email' : !passwordOk ? 'wrong_password' : 'inactive_user';
    logger.warn({ requestId, reason, userId: user?.id }, 'login failed');
    throw new UnauthenticatedError('Invalid email or password');
  }

  const { passwordHash: _hash, ...publicUser } = user;
  return issueToken(publicUser);
}

export async function getProfile(ctx: RequestContext) {
  const user = await prisma.user.findUnique({
    where: { id: ctx.actor.id },
    select: {
      ...publicUserSelect,
      branch: { select: { id: true, code: true, name: true } },
      customer: { select: { id: true, branchId: true } },
    },
  });
  if (!user) throw new NotFoundError('User');
  return user;
}

export async function changePassword(ctx: RequestContext, input: ChangePasswordInput): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: ctx.actor.id }, select: { passwordHash: true } });
  if (!user) throw new NotFoundError('User');
  if (!(await verifyPassword(input.currentPassword, user.passwordHash))) {
    // 400 rather than 401: the caller IS authenticated; a 401 would make clients log out.
    throw new BadRequestError('Current password is incorrect');
  }
  const passwordHash = await hashPassword(input.newPassword);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: ctx.actor.id }, data: { passwordHash } });
    await recordAudit(tx, {
      actor: ctx.actor,
      action: 'user.password_changed',
      entityType: 'user',
      entityId: ctx.actor.id,
      branchId: ctx.actor.branchId,
      requestId: ctx.requestId,
    });
  });
}

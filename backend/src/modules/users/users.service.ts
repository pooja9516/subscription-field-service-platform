import { InstallationJobStatus, Prisma, Role } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import type { RequestContext } from '../../lib/context';
import { hashPassword } from '../../lib/password';
import { isUniqueViolation } from '../../lib/prisma-errors';
import { toSkipTake } from '../../lib/pagination';
import {
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../../lib/errors';
import { recordAudit } from '../audit/audit.service';
import {
  publicUserSelect,
  type CreateUserInput,
  type ListUsersQuery,
  type PublicUser,
  type UpdateUserInput,
} from './users.schemas';

const BRANCH_ROLES: Role[] = [Role.BRANCH_ADMIN, Role.FIELD_ENGINEER];
/** Jobs an engineer is still responsible for (PENDING jobs have no engineer yet). */
const ENGINEER_ACTIVE_JOB_STATUSES: InstallationJobStatus[] = [InstallationJobStatus.ASSIGNED, InstallationJobStatus.IN_PROGRESS];

async function assertActiveBranch(tx: Prisma.TransactionClient, branchId: string): Promise<void> {
  const branch = await tx.branch.findUnique({ where: { id: branchId }, select: { isActive: true } });
  if (!branch || !branch.isActive) throw new BusinessRuleError('Branch does not exist or is inactive');
}

/**
 * Scope rule: a Branch Admin only sees users of their own branch.
 * Out-of-scope users are reported as "not found" so their existence is not revealed.
 */
async function loadUserInScope(ctx: RequestContext, id: string): Promise<PublicUser> {
  const user = await prisma.user.findUnique({ where: { id }, select: publicUserSelect });
  if (!user) throw new NotFoundError('User');
  if (ctx.actor.role === Role.BRANCH_ADMIN && user.branchId !== ctx.actor.branchId) {
    throw new NotFoundError('User');
  }
  return user;
}

export async function createStaffUser(ctx: RequestContext, input: CreateUserInput): Promise<PublicUser> {
  let branchId = input.branchId ?? null;

  if (ctx.actor.role === Role.BRANCH_ADMIN) {
    // Branch Admins may only add field engineers, and only to their own branch.
    if (input.role !== Role.FIELD_ENGINEER) throw new ForbiddenError('Branch admins can only create field engineers');
    if (branchId && branchId !== ctx.actor.branchId) throw new ForbiddenError('Cannot create users in another branch');
    branchId = ctx.actor.branchId;
  }

  if (BRANCH_ROLES.includes(input.role) && !branchId) {
    throw new ValidationError([{ location: 'body', path: 'branchId', message: 'is required for this role' }]);
  }
  if (input.role === Role.SUPER_ADMIN && branchId) {
    throw new ValidationError([{ location: 'body', path: 'branchId', message: 'must not be set for a super admin' }]);
  }

  const passwordHash = await hashPassword(input.password);

  try {
    return await prisma.$transaction(async (tx) => {
      if (branchId) await assertActiveBranch(tx, branchId);
      const user = await tx.user.create({
        data: {
          email: input.email,
          passwordHash,
          fullName: input.fullName,
          phone: input.phone ?? null,
          role: input.role,
          branchId,
        },
        select: publicUserSelect,
      });
      await recordAudit(tx, {
        actor: ctx.actor,
        action: 'user.created',
        entityType: 'user',
        entityId: user.id,
        branchId: user.branchId,
        metadata: { role: user.role, email: user.email },
        requestId: ctx.requestId,
      });
      return user;
    });
  } catch (err) {
    if (isUniqueViolation(err, 'email')) throw new ConflictError('A user with this email already exists');
    throw err;
  }
}

export async function listUsers(
  ctx: RequestContext,
  query: ListUsersQuery,
): Promise<{ items: PublicUser[]; total: number }> {
  const filters: Prisma.UserWhereInput = {
    ...(query.role ? { role: query.role } : {}),
    ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
    ...(query.branchId ? { branchId: query.branchId } : {}),
    ...(query.search
      ? {
          OR: [
            { fullName: { contains: query.search, mode: 'insensitive' } },
            { email: { contains: query.search, mode: 'insensitive' } },
          ],
        }
      : {}),
  };
  // Scope is AND-ed with the caller's filters: they can narrow the result, never
  // widen it (a branch admin asking for another branch simply gets nothing).
  const where: Prisma.UserWhereInput =
    ctx.actor.role === Role.BRANCH_ADMIN ? { AND: [filters, { branchId: ctx.actor.branchId }] } : filters;

  const [items, total] = await prisma.$transaction([
    prisma.user.findMany({
      where,
      select: publicUserSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      ...toSkipTake(query),
    }),
    prisma.user.count({ where }),
  ]);
  return { items, total };
}

export function getUser(ctx: RequestContext, id: string): Promise<PublicUser> {
  return loadUserInScope(ctx, id);
}

export async function updateUser(ctx: RequestContext, id: string, input: UpdateUserInput): Promise<PublicUser> {
  const target = await loadUserInScope(ctx, id);

  if (ctx.actor.role === Role.BRANCH_ADMIN) {
    if (target.role !== Role.FIELD_ENGINEER) throw new ForbiddenError('Branch admins can only manage field engineers');
    if (input.branchId !== undefined) throw new ForbiddenError('Only a super admin can move users between branches');
  }

  if (input.isActive === false && target.id === ctx.actor.id) {
    throw new BusinessRuleError('You cannot deactivate your own account');
  }

  const movingBranch = input.branchId !== undefined && input.branchId !== target.branchId;
  if (movingBranch && !BRANCH_ROLES.includes(target.role)) {
    throw new BusinessRuleError('Only branch admins and field engineers belong to a branch');
  }

  return prisma.$transaction(async (tx) => {
    if (movingBranch) await assertActiveBranch(tx, input.branchId!);

    // An engineer with work in hand must have it reassigned first; otherwise jobs
    // would be stranded with an inactive engineer or one from another branch.
    const deactivating = input.isActive === false && target.isActive;
    if (target.role === Role.FIELD_ENGINEER && (deactivating || movingBranch)) {
      // Lock the engineer row so a concurrent job assignment (which locks the same
      // row) cannot slip in between this check and the update.
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${target.id}::uuid FOR UPDATE`;
      const openJobs = await tx.installationJob.count({
        where: { assignedEngineerId: target.id, status: { in: ENGINEER_ACTIVE_JOB_STATUSES } },
      });
      if (openJobs > 0) {
        throw new ConflictError('Engineer has open installation jobs; reassign them first', { openJobs });
      }
    }

    const data: Prisma.UserUpdateInput = {
      ...(input.fullName !== undefined ? { fullName: input.fullName } : {}),
      ...(input.phone !== undefined ? { phone: input.phone } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      ...(movingBranch ? { branch: { connect: { id: input.branchId! } } } : {}),
    };
    const updated = await tx.user.update({ where: { id: target.id }, data, select: publicUserSelect });

    // Record only fields that actually changed, with before/after values.
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const key of ['fullName', 'phone', 'isActive', 'branchId'] as const) {
      if (target[key] !== updated[key]) changes[key] = { from: target[key], to: updated[key] };
    }
    if (Object.keys(changes).length > 0) {
      await recordAudit(tx, {
        actor: ctx.actor,
        action: changes.isActive ? (updated.isActive ? 'user.activated' : 'user.deactivated') : 'user.updated',
        entityType: 'user',
        entityId: updated.id,
        branchId: updated.branchId,
        metadata: { changes } as Prisma.InputJsonValue,
        requestId: ctx.requestId,
      });
    }
    return updated;
  });
}

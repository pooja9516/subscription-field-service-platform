import { Prisma, Role } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import type { RequestContext } from '../../lib/context';
import { toSkipTake } from '../../lib/pagination';
import { isUniqueViolation } from '../../lib/prisma-errors';
import { ConflictError, NotFoundError } from '../../lib/errors';
import { recordAudit } from '../audit/audit.service';
import { OPEN_JOB_STATUSES } from '../installations/installations.schemas';
import {
  branchSelect,
  type BranchDto,
  type CreateBranchInput,
  type ListBranchesQuery,
  type UpdateBranchInput,
} from './branches.schemas';

/** Branch Admins can only see their own branch; anything else is "not found". */
function assertInScope(ctx: RequestContext, branchId: string): void {
  if (ctx.actor.role === Role.BRANCH_ADMIN && ctx.actor.branchId !== branchId) {
    throw new NotFoundError('Branch');
  }
}

/** Public list for the registration form: active branches, minimal fields only. */
export function listPublicBranches() {
  return prisma.branch.findMany({
    where: { isActive: true },
    select: { id: true, code: true, name: true },
    orderBy: { name: 'asc' },
  });
}

export async function listBranches(
  ctx: RequestContext,
  query: ListBranchesQuery,
): Promise<{ items: BranchDto[]; total: number }> {
  const filters: Prisma.BranchWhereInput = {
    ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
    ...(query.search
      ? {
          OR: [
            { name: { contains: query.search, mode: 'insensitive' } },
            { code: { contains: query.search, mode: 'insensitive' } },
          ],
        }
      : {}),
  };
  const where: Prisma.BranchWhereInput =
    ctx.actor.role === Role.BRANCH_ADMIN ? { AND: [filters, { id: ctx.actor.branchId! }] } : filters;

  const [items, total] = await prisma.$transaction([
    prisma.branch.findMany({ where, select: branchSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }], ...toSkipTake(query) }),
    prisma.branch.count({ where }),
  ]);
  return { items, total };
}

function countOpenJobs(tx: Prisma.TransactionClient, branchId: string): Promise<number> {
  return tx.installationJob.count({
    where: { status: { in: OPEN_JOB_STATUSES }, subscription: { customer: { branchId } } },
  });
}

export async function getBranch(ctx: RequestContext, id: string) {
  assertInScope(ctx, id);
  const branch = await prisma.branch.findUnique({ where: { id }, select: branchSelect });
  if (!branch) throw new NotFoundError('Branch');

  const [activeBranchAdmins, activeEngineers, customers, openInstallationJobs] = await Promise.all([
    prisma.user.count({ where: { branchId: id, role: Role.BRANCH_ADMIN, isActive: true } }),
    prisma.user.count({ where: { branchId: id, role: Role.FIELD_ENGINEER, isActive: true } }),
    prisma.customer.count({ where: { branchId: id } }),
    countOpenJobs(prisma, id),
  ]);
  return { ...branch, stats: { activeBranchAdmins, activeEngineers, customers, openInstallationJobs } };
}

export async function createBranch(ctx: RequestContext, input: CreateBranchInput): Promise<BranchDto> {
  try {
    return await prisma.$transaction(async (tx) => {
      const branch = await tx.branch.create({ data: input, select: branchSelect });
      await recordAudit(tx, {
        actor: ctx.actor,
        action: 'branch.created',
        entityType: 'branch',
        entityId: branch.id,
        branchId: branch.id,
        metadata: { code: branch.code, name: branch.name },
        requestId: ctx.requestId,
      });
      return branch;
    });
  } catch (err) {
    if (isUniqueViolation(err, 'code')) throw new ConflictError(`Branch code "${input.code}" is already in use`);
    throw err;
  }
}

export async function updateBranch(ctx: RequestContext, id: string, input: UpdateBranchInput): Promise<BranchDto> {
  return prisma.$transaction(async (tx) => {
    // Lock the branch row: deactivation must not interleave with work being
    // created for this branch (which reads the branch's active flag).
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM branches WHERE id = ${id}::uuid FOR UPDATE`;
    if (locked.length === 0) throw new NotFoundError('Branch');
    const before = await tx.branch.findUniqueOrThrow({ where: { id }, select: branchSelect });

    if (input.isActive === false && before.isActive) {
      const openJobs = await countOpenJobs(tx, id);
      if (openJobs > 0) {
        throw new ConflictError('Branch has open installation jobs; complete or cancel them first', { openJobs });
      }
    }

    const updated = await tx.branch.update({ where: { id }, data: input, select: branchSelect });

    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const key of ['name', 'isActive'] as const) {
      if (before[key] !== updated[key]) changes[key] = { from: before[key], to: updated[key] };
    }
    if (Object.keys(changes).length > 0) {
      await recordAudit(tx, {
        actor: ctx.actor,
        action: changes.isActive ? (updated.isActive ? 'branch.activated' : 'branch.deactivated') : 'branch.updated',
        entityType: 'branch',
        entityId: id,
        branchId: id,
        metadata: { changes } as Prisma.InputJsonValue,
        requestId: ctx.requestId,
      });
    }
    return updated;
  });
}

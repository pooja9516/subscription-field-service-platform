import { InstallationJobStatus, Prisma, Role, SubscriptionStatus } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import type { RequestContext } from '../../lib/context';
import { toSkipTake } from '../../lib/pagination';
import { isUniqueViolation } from '../../lib/prisma-errors';
import { BusinessRuleError, ConflictError, NotFoundError } from '../../lib/errors';
import { recordAudit } from '../audit/audit.service';
import { customerScopeFilter } from '../customers/customers.service';
import {
  jobCustomerSelect,
  jobStaffDetailSelect,
  jobStaffSelect,
  type AssignJobInput,
  type CancelJobInput,
  type CreateJobInput,
  type ListJobsQuery,
  OPEN_JOB_STATUSES,
} from './installations.schemas';

/**
 * Which jobs a caller may see:
 *   Super Admin: all · Branch Admin: their branch · Engineer: jobs assigned to them
 *   (including ones cancelled since, so their device learns about it) · Customer: their own.
 */
export function jobScope(ctx: RequestContext): Prisma.InstallationJobWhereInput {
  switch (ctx.actor.role) {
    case Role.SUPER_ADMIN:
      return {};
    case Role.FIELD_ENGINEER:
      return { assignedEngineerId: ctx.actor.id };
    default:
      return { subscription: { customer: customerScopeFilter(ctx) } };
  }
}

const selectFor = (ctx: RequestContext) => (ctx.actor.role === Role.CUSTOMER ? jobCustomerSelect : jobStaffSelect);
const detailSelectFor = (ctx: RequestContext) => (ctx.actor.role === Role.CUSTOMER ? jobCustomerSelect : jobStaffDetailSelect);

const dayStart = (isoDate: string) => new Date(`${isoDate}T00:00:00.000Z`);
const dayAfter = (isoDate: string) => new Date(dayStart(isoDate).getTime() + 86_400_000);

export async function listJobs(ctx: RequestContext, query: ListJobsQuery) {
  const scheduled: Prisma.DateTimeNullableFilter = {
    ...(query.scheduledFrom ? { gte: dayStart(query.scheduledFrom) } : {}),
    ...(query.scheduledTo ? { lt: dayAfter(query.scheduledTo) } : {}), // inclusive end day
  };
  // Each filter is its own condition, so two filters on the same column (e.g.
  // assignedEngineerId + unassigned) combine with AND instead of overwriting.
  const conditions: Prisma.InstallationJobWhereInput[] = [];
  if (query.status) conditions.push({ status: query.status });
  if (query.subscriptionId) conditions.push({ subscriptionId: query.subscriptionId });
  if (query.assignedEngineerId) conditions.push({ assignedEngineerId: query.assignedEngineerId });
  if (query.unassigned !== undefined) conditions.push({ assignedEngineerId: query.unassigned ? null : { not: null } });
  if (query.customerId) conditions.push({ subscription: { customerId: query.customerId } });
  if (query.branchId) conditions.push({ subscription: { customer: { branchId: query.branchId } } });
  if (Object.keys(scheduled).length > 0) conditions.push({ scheduledAt: scheduled });
  // Filters can only narrow the role scope, never widen it.
  const where: Prisma.InstallationJobWhereInput = { AND: [...conditions, jobScope(ctx)] };

  const [items, total] = await prisma.$transaction([
    prisma.installationJob.findMany({
      where,
      select: selectFor(ctx),
      // Soonest scheduled first; unscheduled (needs dispatching) after, newest first.
      orderBy: [{ scheduledAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'desc' }, { id: 'asc' }],
      ...toSkipTake(query),
    }),
    prisma.installationJob.count({ where }),
  ]);
  return { items, total };
}

export async function getJob(ctx: RequestContext, id: string) {
  const job = await prisma.installationJob.findFirst({ where: { AND: [{ id }, jobScope(ctx)] }, select: detailSelectFor(ctx) });
  if (!job) throw new NotFoundError('Installation job');
  return job;
}

/**
 * Office: opens the next installation attempt for a pending subscription whose
 * previous attempt failed or was cancelled (assumption A8: failed jobs are kept
 * as history; a retry is a NEW row with attemptNumber + 1).
 */
export async function createJob(ctx: RequestContext, input: CreateJobInput) {
  const visible = await prisma.subscription.findFirst({
    where: { id: input.subscriptionId, customer: customerScopeFilter(ctx) },
    select: { id: true },
  });
  if (!visible) throw new NotFoundError('Subscription');

  try {
    const jobId = await prisma.$transaction(async (tx) => {
      // Lock order: subscription first (same as webhooks, cancellation, sync).
      const [sub] = await tx.$queryRaw<{ status: SubscriptionStatus; branch_id: string }[]>`
        SELECT s.status, c.branch_id FROM subscriptions s JOIN customers c ON c.id = s.customer_id
        WHERE s.id = ${input.subscriptionId}::uuid FOR UPDATE OF s`;
      if (sub!.status !== SubscriptionStatus.PENDING) {
        throw new ConflictError(`Installation cannot be scheduled for a ${sub!.status.toLowerCase()} subscription`);
      }
      // Same rule as purchase: no new work in an inactive branch. FOR SHARE blocks a
      // concurrent deactivation, which itself refuses while open jobs exist.
      const [branch] = await tx.$queryRaw<{ is_active: boolean }[]>`
        SELECT is_active FROM branches WHERE id = ${sub!.branch_id}::uuid FOR SHARE`;
      if (!branch?.is_active) throw new BusinessRuleError("The customer's branch is inactive");

      const previous = await tx.installationJob.findMany({
        where: { subscriptionId: input.subscriptionId },
        select: { id: true, attemptNumber: true, status: true },
        orderBy: { attemptNumber: 'desc' },
      });
      if (previous.some((j) => j.status === InstallationJobStatus.COMPLETED)) {
        throw new ConflictError('Installation for this subscription is already completed');
      }
      const open = previous.find((j) => OPEN_JOB_STATUSES.includes(j.status));
      if (open) throw new ConflictError('This subscription already has an open installation job', { jobId: open.id });

      const last = previous[0];
      const job = await tx.installationJob.create({
        data: {
          subscriptionId: input.subscriptionId,
          attemptNumber: (last?.attemptNumber ?? 0) + 1,
          preferredDate: input.preferredDate ? dayStart(input.preferredDate) : null,
          notes: input.notes ?? null,
        },
        select: { id: true, attemptNumber: true },
      });
      await recordAudit(tx, {
        actor: ctx.actor,
        action: 'installation_job.created',
        entityType: 'installation_job',
        entityId: job.id,
        branchId: sub!.branch_id,
        metadata: {
          subscriptionId: input.subscriptionId,
          attemptNumber: job.attemptNumber,
          previousJobId: last?.id ?? null,
          previousStatus: last?.status ?? null,
        },
        requestId: ctx.requestId,
      });
      return job.id;
    });
    return getJob(ctx, jobId);
  } catch (err) {
    // Backstop: partial unique index "one open job per subscription" (and attempt number).
    if (isUniqueViolation(err)) throw new ConflictError('This subscription already has an open installation job');
    throw err;
  }
}

const ASSIGNABLE: InstallationJobStatus[] = [InstallationJobStatus.PENDING, InstallationJobStatus.ASSIGNED];

/**
 * Office: assigns a job to an engineer, or reassigns / reschedules an ASSIGNED one.
 *
 * Lock order: subscription -> job -> engineer user row (FOR SHARE).
 * The engineer lock pairs with user deactivation / branch move, which take
 * FOR UPDATE on the same row and then refuse if the engineer has open jobs:
 * whichever transaction comes second sees the other's result, so an inactive
 * or moved engineer can never end up holding an open job.
 */
export async function assignJob(ctx: RequestContext, id: string, input: AssignJobInput) {
  const visible = await prisma.installationJob.findFirst({
    where: { AND: [{ id }, jobScope(ctx)] },
    select: { subscriptionId: true },
  });
  if (!visible) throw new NotFoundError('Installation job');

  await prisma.$transaction(async (tx) => {
    const [sub] = await tx.$queryRaw<{ branch_id: string }[]>`
      SELECT c.branch_id FROM subscriptions s JOIN customers c ON c.id = s.customer_id
      WHERE s.id = ${visible.subscriptionId}::uuid FOR UPDATE OF s`;
    const [job] = await tx.$queryRaw<
      { status: InstallationJobStatus; version: number; assigned_engineer_id: string | null; scheduled_at: Date | null }[]
    >`SELECT status, version, assigned_engineer_id, scheduled_at FROM installation_jobs WHERE id = ${id}::uuid FOR UPDATE`;

    const current = { currentStatus: job!.status, currentVersion: job!.version };
    if (!ASSIGNABLE.includes(job!.status)) {
      const hint = job!.status === InstallationJobStatus.IN_PROGRESS ? ' (work has started: cancel it and open a new attempt instead)' : '';
      throw new ConflictError(`A ${job!.status.toLowerCase().replace('_', ' ')} installation job cannot be assigned${hint}`, current);
    }
    if (job!.version !== input.version) {
      throw new ConflictError('The job was changed since you loaded it; reload and try again', current);
    }

    const [engineer] = await tx.$queryRaw<{ role: Role; is_active: boolean; branch_id: string | null }[]>`
      SELECT role, is_active, branch_id FROM users WHERE id = ${input.engineerId}::uuid FOR SHARE`;
    if (!engineer || engineer.role !== Role.FIELD_ENGINEER) throw new BusinessRuleError('The selected user is not a field engineer');
    if (!engineer.is_active) throw new BusinessRuleError('The selected engineer is inactive');
    if (engineer.branch_id !== sub!.branch_id) throw new BusinessRuleError("The engineer does not belong to the job's branch");

    const scheduledAt = input.scheduledAt ?? job!.scheduled_at;
    await tx.installationJob.update({
      where: { id },
      data: {
        status: InstallationJobStatus.ASSIGNED,
        assignedEngineerId: input.engineerId,
        scheduledAt,
        version: { increment: 1 },
      },
    });
    const previousEngineerId = job!.assigned_engineer_id;
    await recordAudit(tx, {
      actor: ctx.actor,
      action: previousEngineerId && previousEngineerId !== input.engineerId ? 'installation_job.reassigned' : 'installation_job.assigned',
      entityType: 'installation_job',
      entityId: id,
      branchId: sub!.branch_id,
      metadata: {
        engineerId: input.engineerId,
        previousEngineerId,
        scheduledAt: scheduledAt?.toISOString() ?? null,
        previousScheduledAt: job!.scheduled_at?.toISOString() ?? null,
      },
      requestId: ctx.requestId,
    });
  });
  return getJob(ctx, id);
}

/**
 * Office: cancels an open job (pending, assigned or even in progress, e.g. the
 * customer called to cancel the visit while the engineer is offline).
 * The subscription stays PENDING; the office can open a new attempt later.
 * Bumping `version` makes any update the engineer recorded offline against the
 * old version a conflict when it syncs (the office decision wins, assumption A10).
 */
export async function cancelJob(ctx: RequestContext, id: string, input: CancelJobInput) {
  const visible = await prisma.installationJob.findFirst({
    where: { AND: [{ id }, jobScope(ctx)] },
    select: { subscriptionId: true },
  });
  if (!visible) throw new NotFoundError('Installation job');

  await prisma.$transaction(async (tx) => {
    const [sub] = await tx.$queryRaw<{ branch_id: string }[]>`
      SELECT c.branch_id FROM subscriptions s JOIN customers c ON c.id = s.customer_id
      WHERE s.id = ${visible.subscriptionId}::uuid FOR UPDATE OF s`;
    const [job] = await tx.$queryRaw<
      { status: InstallationJobStatus; version: number; attempt_number: number; assigned_engineer_id: string | null }[]
    >`SELECT status, version, attempt_number, assigned_engineer_id FROM installation_jobs WHERE id = ${id}::uuid FOR UPDATE`;

    const current = { currentStatus: job!.status, currentVersion: job!.version };
    if (!OPEN_JOB_STATUSES.includes(job!.status)) {
      throw new ConflictError(`A ${job!.status.toLowerCase()} installation job cannot be cancelled`, current);
    }
    if (job!.version !== input.version) {
      throw new ConflictError('The job was changed since you loaded it; reload and try again', current);
    }

    await tx.installationJob.update({
      where: { id },
      data: {
        status: InstallationJobStatus.CANCELLED,
        cancelledAt: new Date(),
        cancellationReason: input.reason,
        version: { increment: 1 },
      },
    });
    await recordAudit(tx, {
      actor: ctx.actor,
      action: 'installation_job.cancelled',
      entityType: 'installation_job',
      entityId: id,
      branchId: sub!.branch_id,
      metadata: {
        reason: input.reason,
        previousStatus: job!.status,
        subscriptionId: visible.subscriptionId,
        attemptNumber: job!.attempt_number,
        assignedEngineerId: job!.assigned_engineer_id,
      },
      requestId: ctx.requestId,
    });
  });
  return getJob(ctx, id);
}

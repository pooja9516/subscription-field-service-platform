import { InstallationJobStatus, InstallationUpdateOutcome, Prisma, Role } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import type { RequestContext } from '../../lib/context';
import { isUniqueViolation } from '../../lib/prisma-errors';
import { ConflictError, NotFoundError } from '../../lib/errors';
import { recordAudit } from '../audit/audit.service';
import { tryActivate } from '../activation/activation.service';
import { updateSelect, type EngineerUpdateInput } from './installations.schemas';

export type UpdateDto = Prisma.InstallationUpdateGetPayload<{ select: typeof updateSelect }>;

/**
 * Why an update was not applied. Stored in installation_updates.outcome_reason,
 * except DEPENDENCY_MISSING, which is never stored (see DEFERRED below).
 */
export type UpdateReason =
  | 'NOT_ASSIGNED'
  | 'INVALID_TRANSITION'
  | 'JOB_CANCELLED'
  | 'STALE_VERSION'
  | 'DEPENDENCY_NOT_APPLIED'
  | 'DEPENDENCY_MISSING';

export const REASON_MESSAGES: Record<UpdateReason, string> = {
  NOT_ASSIGNED: 'This job is not assigned to you (it may have been reassigned)',
  INVALID_TRANSITION: 'This status change is not allowed from the job\'s current status',
  JOB_CANCELLED: 'The office cancelled this job; your update was not applied',
  STALE_VERSION: 'The job was changed by the office since your device loaded it; refresh and check',
  DEPENDENCY_NOT_APPLIED: 'An earlier update this one depends on was not applied, so this one was not applied either',
  DEPENDENCY_MISSING: 'The update this one depends on has not been received yet; send it first, then retry',
};

/**
 * APPLIED / CONFLICT / REJECTED are final and stored.
 * DEFERRED = the update it depends on has not arrived yet: nothing is stored, so
 * the device keeps it in its outbox and a later retry is evaluated normally.
 */
export type UpdateOutcome = InstallationUpdateOutcome | 'DEFERRED';

export interface EngineerUpdateResult {
  outcome: UpdateOutcome;
  reason: UpdateReason | null;
  /** The stored update; null when DEFERRED. */
  update: UpdateDto | null;
  /** Job state after processing (for the device to refresh its copy). */
  job: { id: string; status: InstallationJobStatus; version: number };
  /** true = this idempotency key was already processed; the stored outcome is returned. */
  replayed: boolean;
  /** true = this update completed the job and the subscription became ACTIVE. */
  activated: boolean;
}

/** The same idempotency key was already used for a different update (client bug). */
export class IdempotencyKeyReusedError extends ConflictError {
  constructor() {
    super('This idempotency key was already used for a different update', { reason: 'IDEMPOTENCY_KEY_REUSED' });
  }
}

/** The engineer state machine. Anything else is INVALID_TRANSITION. */
const ALLOWED: Partial<Record<InstallationJobStatus, InstallationJobStatus[]>> = {
  [InstallationJobStatus.ASSIGNED]: [InstallationJobStatus.IN_PROGRESS, InstallationJobStatus.FAILED], // e.g. customer not home
  [InstallationJobStatus.IN_PROGRESS]: [InstallationJobStatus.COMPLETED, InstallationJobStatus.FAILED],
};

const AUDIT_ACTION: Partial<Record<InstallationJobStatus, string>> = {
  [InstallationJobStatus.IN_PROGRESS]: 'installation_job.started',
  [InstallationJobStatus.COMPLETED]: 'installation_job.completed',
  [InstallationJobStatus.FAILED]: 'installation_job.failed',
};

/**
 * Applies (or refuses) one engineer status update, exactly once per idempotency key.
 *
 * Every processed update is stored WITH its outcome (APPLIED / CONFLICT / REJECTED),
 * so a retry of the same key returns the same answer instead of being evaluated
 * again against a job that has moved on. Not-applied outcomes are results, not
 * exceptions: the caller (HTTP controller or offline batch sync) decides how to report them.
 */
export async function applyEngineerUpdate(ctx: RequestContext, jobId: string, input: EngineerUpdateInput): Promise<EngineerUpdateResult> {
  const engineerId = ctx.actor.id;

  // Replay before anything else: a retried request must get its original answer.
  const previous = await findByKey(engineerId, input.idempotencyKey);
  if (previous) return replay(previous, jobId, input);

  // Engineers may address jobs of their own branch (so a reassigned job gives a
  // clear NOT_ASSIGNED answer); anything else does not exist for them.
  const branchId = ctx.actor.branchId;
  if (ctx.actor.role !== Role.FIELD_ENGINEER || !branchId) throw new NotFoundError('Installation job');
  const visible = await prisma.installationJob.findFirst({
    where: { id: jobId, subscription: { customer: { branchId } } },
    select: { subscriptionId: true },
  });
  if (!visible) throw new NotFoundError('Installation job');

  // Dependency: stored updates never change, so checking outside the lock is safe.
  let dependencyApplied = true;
  if (input.dependsOnKey) {
    const dependency = await findByKey(engineerId, input.dependsOnKey);
    if (!dependency) {
      const job = await prisma.installationJob.findUniqueOrThrow({ where: { id: jobId }, select: { id: true, status: true, version: true } });
      return { outcome: 'DEFERRED', reason: 'DEPENDENCY_MISSING', update: null, job, replayed: false, activated: false };
    }
    dependencyApplied = dependency.outcome === InstallationUpdateOutcome.APPLIED;
  }

  try {
    return await prisma.$transaction((tx) => processUpdate(tx, ctx, jobId, visible.subscriptionId, input, dependencyApplied));
  } catch (err) {
    // The same key sent twice at the same moment: the first insert won.
    if (isUniqueViolation(err)) {
      const winner = await findByKey(engineerId, input.idempotencyKey);
      if (winner) return replay(winner, jobId, input);
    }
    throw err;
  }
}

async function findByKey(engineerId: string, idempotencyKey: string) {
  return prisma.installationUpdate.findUnique({
    where: { engineerId_idempotencyKey: { engineerId, idempotencyKey } },
    select: updateSelect,
  });
}

async function replay(stored: UpdateDto, jobId: string, input: EngineerUpdateInput): Promise<EngineerUpdateResult> {
  // Same key must mean the same request; reusing a key for something else is a client bug.
  if (
    stored.jobId !== jobId ||
    stored.toStatus !== input.toStatus ||
    stored.baseVersion !== input.baseVersion ||
    (stored.dependsOnKey ?? null) !== (input.dependsOnKey ?? null)
  ) {
    throw new IdempotencyKeyReusedError();
  }
  const job = await prisma.installationJob.findUniqueOrThrow({ where: { id: jobId }, select: { id: true, status: true, version: true } });
  return { outcome: stored.outcome, reason: stored.outcomeReason as UpdateReason | null, update: stored, job, replayed: true, activated: false };
}

async function processUpdate(
  tx: Prisma.TransactionClient,
  ctx: RequestContext,
  jobId: string,
  subscriptionId: string,
  input: EngineerUpdateInput,
  dependencyApplied: boolean,
): Promise<EngineerUpdateResult> {
  // Lock order: subscription -> job (same as office cancellation, assignment, webhooks).
  const [sub] = await tx.$queryRaw<{ branch_id: string }[]>`
    SELECT c.branch_id FROM subscriptions s JOIN customers c ON c.id = s.customer_id
    WHERE s.id = ${subscriptionId}::uuid FOR UPDATE OF s`;
  const [job] = await tx.$queryRaw<
    { status: InstallationJobStatus; version: number; assigned_engineer_id: string | null; started_at: Date | null; attempt_number: number }[]
  >`SELECT status, version, assigned_engineer_id, started_at, attempt_number FROM installation_jobs WHERE id = ${jobId}::uuid FOR UPDATE`;

  // Decide, in this order: whose job is it, did the office cancel it, did the
  // update it builds on succeed, is the device's copy current, and is the change
  // allowed from the current status. The first failing check is the reason.
  let reason: UpdateReason | null = null;
  if (job!.assigned_engineer_id !== ctx.actor.id) reason = 'NOT_ASSIGNED';
  else if (job!.status === InstallationJobStatus.CANCELLED) reason = 'JOB_CANCELLED';
  else if (!dependencyApplied) reason = 'DEPENDENCY_NOT_APPLIED';
  else if (job!.version !== input.baseVersion) reason = 'STALE_VERSION';
  else if (!ALLOWED[job!.status]?.includes(input.toStatus)) reason = 'INVALID_TRANSITION';

  const outcome =
    reason === null
      ? InstallationUpdateOutcome.APPLIED
      : reason === 'NOT_ASSIGNED' || reason === 'INVALID_TRANSITION'
        ? InstallationUpdateOutcome.REJECTED
        : InstallationUpdateOutcome.CONFLICT;

  let resultingVersion: number | null = null;
  let activated = false;

  if (outcome === InstallationUpdateOutcome.APPLIED) {
    // Work time from the device (offline work keeps its real time), clamped so a
    // wrong device clock cannot put it in the future or before the job started.
    const now = new Date();
    let at = input.clientRecordedAt < now ? input.clientRecordedAt : now;
    if (job!.started_at && at < job!.started_at) at = job!.started_at;

    resultingVersion = job!.version + 1;
    await tx.installationJob.update({
      where: { id: jobId },
      data: {
        status: input.toStatus,
        version: resultingVersion,
        ...(input.toStatus === InstallationJobStatus.IN_PROGRESS ? { startedAt: at } : {}),
        ...(input.toStatus === InstallationJobStatus.COMPLETED ? { completedAt: at } : {}),
        ...(input.toStatus === InstallationJobStatus.FAILED ? { failureReason: input.failureReason! } : {}),
      },
    });
    await recordAudit(tx, {
      actor: ctx.actor,
      action: AUDIT_ACTION[input.toStatus]!,
      entityType: 'installation_job',
      entityId: jobId,
      branchId: sub!.branch_id,
      metadata: {
        subscriptionId,
        attemptNumber: job!.attempt_number,
        fromStatus: job!.status,
        toStatus: input.toStatus,
        version: resultingVersion,
        idempotencyKey: input.idempotencyKey,
        clientRecordedAt: input.clientRecordedAt.toISOString(),
        ...(input.failureReason ? { failureReason: input.failureReason } : {}),
      },
      requestId: ctx.requestId,
    });
    if (input.toStatus === InstallationJobStatus.COMPLETED) {
      activated = await tryActivate(tx, subscriptionId, { actor: ctx.actor, requestId: ctx.requestId });
    }
  }

  const update = await tx.installationUpdate.create({
    data: {
      jobId,
      engineerId: ctx.actor.id,
      idempotencyKey: input.idempotencyKey,
      dependsOnKey: input.dependsOnKey ?? null,
      baseVersion: input.baseVersion,
      toStatus: input.toStatus,
      notes: input.notes ?? null,
      failureReason: input.failureReason ?? null,
      clientRecordedAt: input.clientRecordedAt,
      outcome,
      outcomeReason: reason,
      resultingVersion,
    },
    select: updateSelect,
  });

  return {
    outcome,
    reason,
    update,
    job: { id: jobId, status: outcome === InstallationUpdateOutcome.APPLIED ? input.toStatus : job!.status, version: resultingVersion ?? job!.version },
    replayed: false,
    activated,
  };
}

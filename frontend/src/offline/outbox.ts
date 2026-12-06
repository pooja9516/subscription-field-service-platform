import type { EngineerTargetStatus, InstallationJob, JobStatus, SyncItemResult } from '../api/types';
import { newIdempotencyKey } from '../api/client';

/**
 * Pure logic of the offline outbox (no IndexedDB, no network), so every rule
 * here is unit-tested directly. The device keeps:
 *   - a local copy of the engineer's jobs, updated OPTIMISTICALLY as they work,
 *   - an ordered outbox of status updates still to be sent.
 */

export interface OutboxItem {
  idempotencyKey: string;
  engineerId: string;
  jobId: string;
  toStatus: EngineerTargetStatus;
  /** The job version this update was made against (what the device showed). */
  baseVersion: number;
  /** Previous queued update for the same job: if it fails on the server, this one must not apply. */
  dependsOnKey?: string;
  clientRecordedAt: string;
  notes?: string;
  failureReason?: string;
  /** Local ordering (monotonic per device). */
  seq: number;
}

/** A not-applied update, kept for the engineer to read. */
export interface SyncIssue {
  idempotencyKey: string;
  jobId: string;
  jobLabel: string;
  toStatus: EngineerTargetStatus;
  outcome: 'CONFLICT' | 'REJECTED';
  reason: string | null;
  message: string;
  at: string;
}

/** Same state machine as the server (installation-updates.service.ts). */
const NEXT: Partial<Record<JobStatus, EngineerTargetStatus[]>> = {
  ASSIGNED: ['IN_PROGRESS', 'FAILED'],
  IN_PROGRESS: ['COMPLETED', 'FAILED'],
};

export function allowedActions(status: JobStatus): EngineerTargetStatus[] {
  return NEXT[status] ?? [];
}

export interface PlanInput {
  engineerId: string;
  toStatus: EngineerTargetStatus;
  notes?: string;
  failureReason?: string;
  now?: Date;
  seq: number;
}

/**
 * Builds the outbox item for a button tap.
 * baseVersion = the LOCAL job version, which already includes earlier queued
 * (optimistic) updates. dependsOnKey links it to the previous queued update of
 * the same job, closing the gap described in docs/architecture.md section 4.
 */
export function planUpdate(job: InstallationJob, queuedForJob: OutboxItem[], input: PlanInput): OutboxItem {
  if (!allowedActions(job.status).includes(input.toStatus)) {
    throw new Error(`Cannot move a ${job.status} job to ${input.toStatus}`);
  }
  if (input.toStatus === 'FAILED' && !input.failureReason?.trim()) {
    throw new Error('A failure reason is required');
  }
  const previous = [...queuedForJob].sort((a, b) => a.seq - b.seq).at(-1);
  return {
    idempotencyKey: newIdempotencyKey('upd'),
    engineerId: input.engineerId,
    jobId: job.id,
    toStatus: input.toStatus,
    baseVersion: job.version,
    ...(previous ? { dependsOnKey: previous.idempotencyKey } : {}),
    clientRecordedAt: (input.now ?? new Date()).toISOString(),
    ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
    ...(input.failureReason?.trim() ? { failureReason: input.failureReason.trim() } : {}),
    seq: input.seq,
  };
}

/** What the job looks like on the device once the queued update is applied locally. */
export function applyOptimistic(job: InstallationJob, item: OutboxItem): InstallationJob {
  return {
    ...job,
    status: item.toStatus,
    version: job.version + 1,
    ...(item.toStatus === 'IN_PROGRESS' ? { startedAt: item.clientRecordedAt } : {}),
    ...(item.toStatus === 'COMPLETED' ? { completedAt: item.clientRecordedAt } : {}),
    ...(item.toStatus === 'FAILED' ? { failureReason: item.failureReason ?? null } : {}),
  };
}

/**
 * After a sync: the server's job list is the truth. Updates still in the outbox
 * (DEFERRED, or not sent yet) are re-applied on top so the engineer keeps seeing
 * their own pending work.
 */
export function mergeServerJobs(serverJobs: InstallationJob[], remaining: OutboxItem[]): InstallationJob[] {
  const byId = new Map(serverJobs.map((j) => [j.id, j]));
  for (const item of [...remaining].sort((a, b) => a.seq - b.seq)) {
    const job = byId.get(item.jobId);
    if (job && allowedActions(job.status).includes(item.toStatus)) byId.set(job.id, applyOptimistic(job, item));
  }
  return [...byId.values()];
}

export interface ResultPlan {
  /** Final answers: drop from the outbox. */
  remove: string[];
  /** DEFERRED: keep and send again. */
  keep: string[];
  issues: SyncIssue[];
  activated: number;
}

/** Decides what to do with each item after the server answered. */
export function planResults(sent: OutboxItem[], results: SyncItemResult[], jobLabel: (jobId: string) => string, now = new Date()): ResultPlan {
  const plan: ResultPlan = { remove: [], keep: [], issues: [], activated: 0 };
  const byKey = new Map(results.map((r) => [r.idempotencyKey, r]));
  for (const item of sent) {
    const result = byKey.get(item.idempotencyKey);
    if (!result || result.retry) {
      plan.keep.push(item.idempotencyKey); // no answer for it, or DEFERRED
      continue;
    }
    plan.remove.push(item.idempotencyKey);
    if (result.activated) plan.activated += 1;
    if (result.outcome === 'CONFLICT' || result.outcome === 'REJECTED') {
      plan.issues.push({
        idempotencyKey: item.idempotencyKey,
        jobId: item.jobId,
        jobLabel: jobLabel(item.jobId),
        toStatus: item.toStatus,
        outcome: result.outcome,
        reason: result.reason,
        message: result.message ?? 'Update was not applied',
        at: now.toISOString(),
      });
    }
  }
  return plan;
}

/** Fields sent to the API (local-only fields stripped). */
export function toSyncPayload(item: OutboxItem) {
  const { engineerId: _e, seq: _s, ...payload } = item;
  return payload;
}

import type { InstallationJobStatus } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import type { RequestContext } from '../../lib/context';
import { NotFoundError } from '../../lib/errors';
import {
  applyEngineerUpdate,
  IdempotencyKeyReusedError,
  REASON_MESSAGES,
  type UpdateOutcome,
  type UpdateReason,
} from './installation-updates.service';
import { jobStaffSelect, OPEN_JOB_STATUSES, type SyncInput } from './installations.schemas';

type SyncReason = UpdateReason | 'JOB_NOT_FOUND' | 'IDEMPOTENCY_KEY_REUSED';

export interface SyncItemResult {
  idempotencyKey: string;
  jobId: string;
  outcome: UpdateOutcome;
  reason: SyncReason | null;
  message: string | null;
  /** true = this key was processed in an earlier sync; the stored answer is returned. */
  replayed: boolean;
  /** Device instruction: keep the update in the outbox and send it again later. */
  retry: boolean;
  updateId: string | null;
  job: { id: string; status: InstallationJobStatus; version: number } | null;
  activated: boolean;
}

const SYNC_ONLY_MESSAGES: Record<'JOB_NOT_FOUND' | 'IDEMPOTENCY_KEY_REUSED', string> = {
  JOB_NOT_FOUND: 'This job does not exist or is not in your branch',
  IDEMPOTENCY_KEY_REUSED: 'This idempotency key was already used for a different update',
};

/**
 * Offline sync for engineers: replays the device outbox, oldest first, then
 * returns the engineer's current jobs so the device can refresh its copy.
 *
 * Each update runs in its OWN transaction (they are separate real-world events;
 * a conflict on one must not undo another). Ordering matters, so items are
 * processed one after another, never in parallel.
 *
 * Crash safety: if processing stops half-way (500), the already-processed items
 * are stored; the device re-sends the whole batch and those items replay their
 * stored result. Nothing is applied twice.
 */
export async function syncInstallationUpdates(ctx: RequestContext, input: SyncInput) {
  const results: SyncItemResult[] = [];

  for (const item of input.updates) {
    const { jobId, ...update } = item;
    const base = { idempotencyKey: item.idempotencyKey, jobId };
    try {
      const r = await applyEngineerUpdate(ctx, jobId, update);
      results.push({
        ...base,
        outcome: r.outcome,
        reason: r.reason,
        message: r.reason ? REASON_MESSAGES[r.reason] : null,
        replayed: r.replayed,
        retry: r.outcome === 'DEFERRED',
        updateId: r.update?.id ?? null,
        job: r.job,
        activated: r.activated,
      });
    } catch (err) {
      // Per-item client problems become item results; anything unexpected aborts (500, safe to resend).
      const reason = err instanceof NotFoundError ? 'JOB_NOT_FOUND' : err instanceof IdempotencyKeyReusedError ? 'IDEMPOTENCY_KEY_REUSED' : null;
      if (!reason) throw err;
      results.push({
        ...base,
        outcome: 'REJECTED',
        reason,
        message: SYNC_ONLY_MESSAGES[reason],
        replayed: false,
        retry: false,
        updateId: null,
        job: null,
        activated: false,
      });
    }
  }

  // Fresh server state, authoritative for the device: every OPEN job assigned to
  // the engineer, plus jobs of theirs the batch touched (e.g. now cancelled, so the
  // device can show why). A job missing from this list is no longer the
  // engineer's work (cancelled or reassigned while offline) and can be dropped.
  const touched = [...new Set(input.updates.map((u) => u.jobId))];
  const jobs = await prisma.installationJob.findMany({
    where: {
      assignedEngineerId: ctx.actor.id,
      OR: [{ status: { in: OPEN_JOB_STATUSES } }, { id: { in: touched } }],
    },
    select: jobStaffSelect,
    orderBy: [{ scheduledAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }, { id: 'asc' }],
  });

  return {
    serverTime: new Date().toISOString(),
    summary: countBy(results.map((r) => r.outcome)),
    results,
    jobs,
  };
}

function countBy(values: string[]): Record<string, number> {
  return values.reduce<Record<string, number>>((acc, v) => ({ ...acc, [v]: (acc[v] ?? 0) + 1 }), {});
}

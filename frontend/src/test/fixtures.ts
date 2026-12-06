import type { InstallationJob, JobStatus, SyncItemResult, SyncResponse } from '../api/types';

export const ENGINEER = '11111111-1111-4111-8111-111111111111';
export const OTHER_ENGINEER = '22222222-2222-4222-8222-222222222222';

let counter = 0;

export function makeJob(overrides: Partial<InstallationJob> = {}): InstallationJob {
  counter += 1;
  const id = overrides.id ?? `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
  return {
    id,
    subscriptionId: `sub-${id}`,
    attemptNumber: 1,
    status: 'ASSIGNED' as JobStatus,
    version: 1,
    preferredDate: null,
    scheduledAt: '2026-12-10T05:30:00.000Z',
    startedAt: null,
    completedAt: null,
    cancelledAt: null,
    assignedEngineerId: ENGINEER,
    failureReason: null,
    cancellationReason: null,
    notes: null,
    assignedEngineer: { id: ENGINEER, fullName: 'Field Engineer' },
    subscription: {
      id: `sub-${id}`,
      serviceNameSnapshot: 'Water Purifier',
      planNameSnapshot: 'Annual',
      customer: { id: 'c1', fullName: 'Asha Rao', phone: '+919800000000', branchId: 'b1' },
    },
    ...overrides,
  };
}

/**
 * A tiny in-memory imitation of POST /sync/installation-updates that follows
 * the server's rules closely enough for client tests: idempotent replays by key,
 * version check (CONFLICT STALE_VERSION), dependsOn handling, DEFERRED when the
 * dependency is unknown. Each test can also force an outcome per key.
 */
export class FakeSyncServer {
  jobs = new Map<string, InstallationJob>();
  stored = new Map<string, SyncItemResult>();
  calls: Array<Array<Record<string, unknown>>> = [];
  forced = new Map<string, Partial<SyncItemResult>>();
  /** When set, the server applies the batch but the response is "lost" (network error). */
  loseNextResponse = false;
  offline = false;

  constructor(jobs: InstallationJob[]) {
    for (const j of jobs) this.jobs.set(j.id, structuredClone(j));
  }

  handle(updates: Array<Record<string, unknown>>, networkError: () => Error): SyncResponse {
    if (this.offline) throw networkError();
    this.calls.push(updates);
    const results: SyncItemResult[] = updates.map((u) => this.one(u));
    if (this.loseNextResponse) {
      this.loseNextResponse = false;
      throw networkError();
    }
    return { serverTime: new Date().toISOString(), summary: {}, results, jobs: [...this.jobs.values()].map((j) => structuredClone(j)) };
  }

  private one(u: Record<string, unknown>): SyncItemResult {
    const key = u.idempotencyKey as string;
    const replay = this.stored.get(key);
    if (replay) return { ...replay, replayed: true };

    const job = this.jobs.get(u.jobId as string)!;
    const base = { idempotencyKey: key, jobId: job.id, replayed: false, retry: false, activated: false };
    const forced = this.forced.get(key);
    let result: SyncItemResult;

    if (forced) {
      result = { ...base, outcome: 'CONFLICT', reason: 'STALE_VERSION', message: 'Changed in the office', job: { id: job.id, status: job.status, version: job.version }, ...forced };
    } else if (u.dependsOnKey && !this.stored.has(u.dependsOnKey as string)) {
      return { ...base, outcome: 'DEFERRED', reason: 'DEPENDENCY_MISSING', message: 'Waiting for an earlier update', retry: true, job: null };
    } else if (u.dependsOnKey && this.stored.get(u.dependsOnKey as string)!.outcome !== 'APPLIED') {
      result = { ...base, outcome: 'REJECTED', reason: 'DEPENDENCY_NOT_APPLIED', message: 'An earlier update was not applied', job: { id: job.id, status: job.status, version: job.version } };
    } else if (u.baseVersion !== job.version) {
      result = { ...base, outcome: 'CONFLICT', reason: 'STALE_VERSION', message: 'Job changed since', job: { id: job.id, status: job.status, version: job.version } };
    } else {
      job.status = u.toStatus as JobStatus;
      job.version += 1;
      result = { ...base, outcome: 'APPLIED', reason: null, message: null, activated: u.toStatus === 'COMPLETED', job: { id: job.id, status: job.status, version: job.version } };
    }
    if (result.retry) return result; // forced DEFERRED: not stored, like the server
    this.stored.set(key, result);
    return result;
  }
}

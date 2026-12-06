import { beforeEach, describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { ApiError } from '../api/client';
import type { InstallationJob } from '../api/types';
import { ENGINEER, FakeSyncServer, OTHER_ENGINEER, makeJob } from '../test/fixtures';
import { applyOptimistic, planUpdate } from './outbox';
import { offlineStore, resetDbConnectionForTests } from './store';
import { SYNC_BATCH_SIZE, syncNow, type SyncTransport } from './sync';

const networkError = () => new ApiError(0, 'NETWORK_ERROR', 'Cannot reach the server.');

function transportFor(server: FakeSyncServer): SyncTransport {
  return async (updates) => server.handle(updates as Array<Record<string, unknown>>, networkError);
}

/** What the engineer's tap does: plan, then queue + optimistic update in one transaction. */
async function tap(engineerId: string, jobId: string, toStatus: 'IN_PROGRESS' | 'COMPLETED' | 'FAILED', failureReason?: string) {
  const job = (await offlineStore.getJobs(engineerId)).find((j) => j.id === jobId)!;
  const queued = (await offlineStore.getOutbox(engineerId)).filter((i) => i.jobId === jobId);
  const item = planUpdate(job, queued, { engineerId, toStatus, seq: await offlineStore.nextSeq(), ...(failureReason ? { failureReason } : {}) });
  await offlineStore.enqueue(item, applyOptimistic(job, item));
  return item;
}

const jobOf = async (id: string, engineerId = ENGINEER) => (await offlineStore.getJobs(engineerId)).find((j) => j.id === id);

let job: InstallationJob;
let server: FakeSyncServer;

beforeEach(async () => {
  // A brand-new, empty IndexedDB for every test.
  globalThis.indexedDB = new IDBFactory();
  resetDbConnectionForTests();
  job = makeJob({ version: 1 });
  server = new FakeSyncServer([job]);
  await offlineStore.replaceJobs(ENGINEER, [job]);
});

describe('syncNow', () => {
  it('offline: keeps every queued update and the optimistic job state', async () => {
    await tap(ENGINEER, job.id, 'IN_PROGRESS');
    await tap(ENGINEER, job.id, 'COMPLETED');
    server.offline = true;

    const report = await syncNow(ENGINEER, offlineStore, transportFor(server));

    expect(report).toMatchObject({ ok: false, offline: true, sent: 0 });
    expect(await offlineStore.getOutbox(ENGINEER)).toHaveLength(2);
    expect(await jobOf(job.id)).toMatchObject({ status: 'COMPLETED', version: 3 });
    expect(await offlineStore.getMeta(`lastSync:${ENGINEER}`)).toBeNull();
  });

  it('back online: sends queued updates IN ORDER, empties the outbox and stores the server state', async () => {
    const first = await tap(ENGINEER, job.id, 'IN_PROGRESS');
    const second = await tap(ENGINEER, job.id, 'COMPLETED');

    const report = await syncNow(ENGINEER, offlineStore, transportFor(server));

    expect(report).toMatchObject({ ok: true, sent: 2, applied: 2, issues: 0, deferred: 0, activated: 1 });
    expect(server.calls).toHaveLength(1);
    expect(server.calls[0]!.map((u) => u.idempotencyKey)).toEqual([first.idempotencyKey, second.idempotencyKey]);
    expect(server.calls[0]![1]).toMatchObject({ baseVersion: 2, dependsOnKey: first.idempotencyKey });
    expect(await offlineStore.getOutbox(ENGINEER)).toEqual([]);
    expect(await jobOf(job.id)).toMatchObject({ status: 'COMPLETED', version: 3 });
    expect(await offlineStore.getMeta(`lastSync:${ENGINEER}`)).not.toBeNull();
  });

  it('a response lost after the server applied it: the retry sends the SAME keys and is not applied twice', async () => {
    const first = await tap(ENGINEER, job.id, 'IN_PROGRESS');
    server.loseNextResponse = true;

    const lost = await syncNow(ENGINEER, offlineStore, transportFor(server));
    expect(lost).toMatchObject({ ok: false, offline: true });
    expect(await offlineStore.getOutbox(ENGINEER)).toHaveLength(1); // device does not know it was applied

    const retry = await syncNow(ENGINEER, offlineStore, transportFor(server));
    expect(retry).toMatchObject({ ok: true, applied: 1 });
    expect(server.calls[1]![0]!.idempotencyKey).toBe(first.idempotencyKey);
    expect(server.jobs.get(job.id)).toMatchObject({ status: 'IN_PROGRESS', version: 2 }); // applied exactly once
    expect(await offlineStore.getOutbox(ENGINEER)).toEqual([]);
  });

  it('conflict: the office changed the job meanwhile; the engineer gets an issue and sees the real state', async () => {
    await tap(ENGINEER, job.id, 'IN_PROGRESS');
    await tap(ENGINEER, job.id, 'COMPLETED');
    // The office cancels while the engineer is offline.
    server.jobs.set(job.id, { ...job, status: 'CANCELLED', version: 2 });

    const report = await syncNow(ENGINEER, offlineStore, transportFor(server));

    expect(report).toMatchObject({ ok: true, applied: 0, issues: 2 });
    const issues = await offlineStore.getIssues(ENGINEER);
    expect(issues.map((i) => i.reason).sort()).toEqual(['DEPENDENCY_NOT_APPLIED', 'STALE_VERSION']);
    expect(issues[0]!.jobLabel).toBe('Water Purifier – Asha Rao');
    expect(await offlineStore.getOutbox(ENGINEER)).toEqual([]);
    expect(await jobOf(job.id)).toMatchObject({ status: 'CANCELLED', version: 2 }); // optimistic state rolled back
  });

  it('DEFERRED items stay queued (not re-sent in the same run) and still show on the device', async () => {
    const first = await tap(ENGINEER, job.id, 'IN_PROGRESS');
    const second = await tap(ENGINEER, job.id, 'COMPLETED');
    // Simulate the first update still missing on the server, so the second is DEFERRED.
    await offlineStore.removeFromOutbox([first.idempotencyKey]);
    await offlineStore.replaceJobs(ENGINEER, [applyOptimistic(job, first)]);

    const report = await syncNow(ENGINEER, offlineStore, transportFor(server));

    expect(report).toMatchObject({ ok: true, deferred: 1, applied: 0 });
    expect(server.calls).toHaveLength(1);
    expect((await offlineStore.getOutbox(ENGINEER)).map((i) => i.idempotencyKey)).toEqual([second.idempotencyKey]);
    expect(await offlineStore.getIssues(ENGINEER)).toEqual([]);
  });

  it(`sends a long outbox in batches of ${SYNC_BATCH_SIZE}, in order`, async () => {
    const jobs = Array.from({ length: 120 }, () => makeJob());
    server = new FakeSyncServer(jobs);
    await offlineStore.replaceJobs(ENGINEER, jobs);
    for (const j of jobs) await tap(ENGINEER, j.id, 'IN_PROGRESS');

    const report = await syncNow(ENGINEER, offlineStore, transportFor(server));

    expect(server.calls.map((c) => c.length)).toEqual([50, 50, 20]);
    expect(server.calls.flat().map((u) => u.jobId)).toEqual(jobs.map((j) => j.id));
    expect(report).toMatchObject({ ok: true, sent: 120, applied: 120 });
    expect(await offlineStore.getOutbox(ENGINEER)).toEqual([]);
  });

  it("never sends another engineer's queued updates from a shared device", async () => {
    const theirs = makeJob({ assignedEngineerId: OTHER_ENGINEER });
    await offlineStore.replaceJobs(OTHER_ENGINEER, [theirs]);
    await tap(OTHER_ENGINEER, theirs.id, 'IN_PROGRESS');
    await tap(ENGINEER, job.id, 'IN_PROGRESS');

    await syncNow(ENGINEER, offlineStore, transportFor(server));

    expect(server.calls.flat().map((u) => u.jobId)).toEqual([job.id]);
    expect(await offlineStore.getOutbox(OTHER_ENGINEER)).toHaveLength(1);
  });

  it('an unexpected server error (500) keeps the outbox and reports the error', async () => {
    await tap(ENGINEER, job.id, 'IN_PROGRESS');
    const failing: SyncTransport = async () => {
      throw new ApiError(500, 'INTERNAL_ERROR', 'Something went wrong');
    };

    const report = await syncNow(ENGINEER, offlineStore, failing);

    expect(report).toMatchObject({ ok: false, offline: false, error: 'Something went wrong' });
    expect(await offlineStore.getOutbox(ENGINEER)).toHaveLength(1);
  });
});

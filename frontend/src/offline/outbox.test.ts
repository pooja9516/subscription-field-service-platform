import { describe, expect, it } from 'vitest';
import { allowedActions, applyOptimistic, mergeServerJobs, planResults, planUpdate, toSyncPayload, type OutboxItem } from './outbox';
import { ENGINEER, makeJob } from '../test/fixtures';
import type { SyncItemResult } from '../api/types';

const now = new Date('2026-12-05T10:00:00.000Z');

describe('allowedActions (same state machine as the server)', () => {
  it('lets an engineer start or fail an ASSIGNED job, and complete or fail an IN_PROGRESS one', () => {
    expect(allowedActions('ASSIGNED')).toEqual(['IN_PROGRESS', 'FAILED']);
    expect(allowedActions('IN_PROGRESS')).toEqual(['COMPLETED', 'FAILED']);
  });
  it('allows nothing on PENDING or final states', () => {
    for (const s of ['PENDING', 'COMPLETED', 'FAILED', 'CANCELLED'] as const) expect(allowedActions(s)).toEqual([]);
  });
});

describe('planUpdate', () => {
  it('uses the job version shown on the device as baseVersion and has no dependency for the first update', () => {
    const job = makeJob({ version: 3 });
    const item = planUpdate(job, [], { engineerId: ENGINEER, toStatus: 'IN_PROGRESS', now, seq: 1 });
    expect(item).toMatchObject({ jobId: job.id, toStatus: 'IN_PROGRESS', baseVersion: 3, clientRecordedAt: now.toISOString(), seq: 1 });
    expect(item.dependsOnKey).toBeUndefined();
    expect(item.idempotencyKey).toMatch(/^upd-[0-9a-f-]{36}$/);
  });

  it('chains a second offline update to the LAST queued update of the same job', () => {
    const job = makeJob();
    const first = planUpdate(job, [], { engineerId: ENGINEER, toStatus: 'IN_PROGRESS', seq: 1 });
    const local = applyOptimistic(job, first);
    const second = planUpdate(local, [first], { engineerId: ENGINEER, toStatus: 'COMPLETED', seq: 2 });
    expect(second.dependsOnKey).toBe(first.idempotencyKey);
    expect(second.baseVersion).toBe(job.version + 1);
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
  });

  it('refuses a transition the server would refuse', () => {
    expect(() => planUpdate(makeJob({ status: 'ASSIGNED' }), [], { engineerId: ENGINEER, toStatus: 'COMPLETED', seq: 1 })).toThrow(/Cannot move/);
    expect(() => planUpdate(makeJob({ status: 'CANCELLED' }), [], { engineerId: ENGINEER, toStatus: 'IN_PROGRESS', seq: 1 })).toThrow(/Cannot move/);
  });

  it('requires a failure reason for FAILED, and trims text fields', () => {
    expect(() => planUpdate(makeJob(), [], { engineerId: ENGINEER, toStatus: 'FAILED', failureReason: '  ', seq: 1 })).toThrow(/reason/);
    const item = planUpdate(makeJob(), [], { engineerId: ENGINEER, toStatus: 'FAILED', failureReason: ' Customer away ', notes: '  ', seq: 1 });
    expect(item.failureReason).toBe('Customer away');
    expect(item.notes).toBeUndefined();
  });
});

describe('applyOptimistic', () => {
  it('moves the local copy forward one version and records the device time', () => {
    const job = makeJob({ version: 2 });
    const started = applyOptimistic(job, planUpdate(job, [], { engineerId: ENGINEER, toStatus: 'IN_PROGRESS', now, seq: 1 }));
    expect(started).toMatchObject({ status: 'IN_PROGRESS', version: 3, startedAt: now.toISOString() });
    expect(job.status).toBe('ASSIGNED'); // input not mutated
  });
});

describe('mergeServerJobs', () => {
  it('takes the server state as truth and re-applies updates still waiting in the outbox', () => {
    const job = makeJob({ version: 1 });
    const pending = planUpdate(job, [], { engineerId: ENGINEER, toStatus: 'IN_PROGRESS', seq: 1 });
    const [merged] = mergeServerJobs([job], [pending]);
    expect(merged).toMatchObject({ status: 'IN_PROGRESS', version: 2 });
  });

  it('does not re-apply a pending update that no longer fits (e.g. the office cancelled the job)', () => {
    const job = makeJob();
    const pending = planUpdate(job, [], { engineerId: ENGINEER, toStatus: 'IN_PROGRESS', seq: 1 });
    const [merged] = mergeServerJobs([{ ...job, status: 'CANCELLED', version: 2 }], [pending]);
    expect(merged).toMatchObject({ status: 'CANCELLED', version: 2 });
  });

  it('drops jobs the server no longer returns (e.g. reassigned to someone else)', () => {
    expect(mergeServerJobs([], [])).toEqual([]);
  });
});

describe('planResults', () => {
  const item = (key: string): OutboxItem => ({ idempotencyKey: key, engineerId: ENGINEER, jobId: 'j1', toStatus: 'IN_PROGRESS', baseVersion: 1, clientRecordedAt: now.toISOString(), seq: 1 });
  const result = (key: string, outcome: SyncItemResult['outcome'], extra: Partial<SyncItemResult> = {}): SyncItemResult => ({
    idempotencyKey: key, jobId: 'j1', outcome, reason: null, message: null, replayed: false, retry: false, job: null, activated: false, ...extra,
  });

  it('removes final answers, keeps DEFERRED and unanswered items, and turns CONFLICT/REJECTED into issues', () => {
    const plan = planResults(
      [item('a'), item('b'), item('c'), item('d'), item('e')],
      [
        result('a', 'APPLIED', { activated: true }),
        result('b', 'CONFLICT', { reason: 'STALE_VERSION', message: 'Changed in the office' }),
        result('c', 'REJECTED', { reason: 'DEPENDENCY_NOT_APPLIED' }),
        result('d', 'DEFERRED', { retry: true }),
      ],
      () => 'Job label',
      now,
    );
    expect(plan.remove).toEqual(['a', 'b', 'c']);
    expect(plan.keep).toEqual(['d', 'e']);
    expect(plan.activated).toBe(1);
    expect(plan.issues.map((i) => [i.idempotencyKey, i.outcome, i.reason])).toEqual([
      ['b', 'CONFLICT', 'STALE_VERSION'],
      ['c', 'REJECTED', 'DEPENDENCY_NOT_APPLIED'],
    ]);
    expect(plan.issues[0]).toMatchObject({ jobLabel: 'Job label', message: 'Changed in the office', at: now.toISOString() });
    expect(plan.issues[1]?.message).toBe('Update was not applied');
  });
});

describe('toSyncPayload', () => {
  it('strips device-only fields', () => {
    const job = makeJob();
    const payload = toSyncPayload(planUpdate(job, [], { engineerId: ENGINEER, toStatus: 'IN_PROGRESS', seq: 7 }));
    expect(payload).not.toHaveProperty('engineerId');
    expect(payload).not.toHaveProperty('seq');
    expect(Object.keys(payload).sort()).toEqual(['baseVersion', 'clientRecordedAt', 'idempotencyKey', 'jobId', 'toStatus']);
  });
});

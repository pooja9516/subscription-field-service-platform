import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { Role } from '@prisma/client';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import * as activation from '../../src/modules/activation/activation.service';
import {
  createAddress,
  createBranch,
  createCustomerWithLogin,
  createPlan,
  createUser,
  resetDatabase,
  tokenFor,
} from '../helpers/db';

const app = createApp();
type Actor = { id: string; role: Role };
const auth = (user: Actor) => ({ Authorization: `Bearer ${tokenFor(user)}` });
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

beforeEach(resetDatabase);

/** Branch, admin, engineer and a purchased subscription whose job is ASSIGNED to the engineer (version 2). */
async function world() {
  const branch = await createBranch();
  const admin = await createUser(Role.BRANCH_ADMIN, { branchId: branch.id });
  const engineer = await createUser(Role.FIELD_ENGINEER, { branchId: branch.id });
  const jobs = await addAssignedJob(branch.id, admin, engineer);
  return { branch, admin, engineer, ...jobs };
}

async function addAssignedJob(branchId: string, admin: Actor, engineer: Actor) {
  const { user: customerUser, customer } = await createCustomerWithLogin(branchId);
  const address = await createAddress(customer.id);
  const plan = await createPlan();
  const sub = await request(app).post('/api/v1/subscriptions').set(auth(customerUser)).send({ addressId: address.id, planId: plan.id });
  const jobId = sub.body.data.installationJobs[0].id as string;
  const assigned = await request(app).post(`/api/v1/installation-jobs/${jobId}/assign`).set(auth(admin)).send({ engineerId: engineer.id, version: 1 });
  expect(assigned.status).toBe(200);
  return { customerUser, subscriptionId: sub.body.data.id as string, jobId };
}

const sync = (by: Actor, updates: object[]) => request(app).post('/api/v1/sync/installation-updates').set(auth(by)).send({ updates });
const job = (id: string) => prisma.installationJob.findUniqueOrThrow({ where: { id } });

/** The outbox an engineer builds while offline: "start work" then "completed" (depends on start). */
function offlineVisit(jobId: string, opts: { baseVersion?: number; startedAt?: string; completedAt?: string } = {}) {
  const startKey = `start-${randomUUID()}`;
  const base = opts.baseVersion ?? 2;
  return [
    { jobId, idempotencyKey: startKey, baseVersion: base, toStatus: 'IN_PROGRESS', clientRecordedAt: opts.startedAt ?? minutesAgo(120), notes: 'Arrived' },
    { jobId, idempotencyKey: `done-${randomUUID()}`, dependsOnKey: startKey, baseVersion: base + 1, toStatus: 'COMPLETED', clientRecordedAt: opts.completedAt ?? minutesAgo(60) },
  ];
}

async function markPaid(subscriptionId: string) {
  const invoice = await prisma.invoice.findUniqueOrThrow({ where: { subscriptionId } });
  const payment = await prisma.payment.create({
    data: {
      invoiceId: invoice.id, provider: 'mock', providerPaymentId: `mock_pay_${randomUUID()}`, idempotencyKey: randomUUID(),
      status: 'SUCCEEDED', amountMinor: invoice.amountMinor, currency: invoice.currency, succeededAt: new Date(),
    },
  });
  await prisma.invoice.update({ where: { id: invoice.id }, data: { status: 'PAID', paidAt: new Date(), paidByPaymentId: payment.id } });
}

describe('POST /sync/installation-updates: replaying the offline outbox', () => {
  it('applies a whole offline visit in order, keeping the device times', async () => {
    const w = await world();
    const outbox = offlineVisit(w.jobId);
    const res = await sync(w.engineer, outbox);

    expect(res.status).toBe(200);
    expect(res.body.data.summary).toEqual({ APPLIED: 2 });
    expect(res.body.data.results.map((r: { outcome: string; retry: boolean }) => [r.outcome, r.retry])).toEqual([['APPLIED', false], ['APPLIED', false]]);
    expect(res.body.data.results[1].job).toEqual({ id: w.jobId, status: 'COMPLETED', version: 4 });

    const j = await job(w.jobId);
    expect(j.startedAt!.toISOString()).toBe(outbox[0]!.clientRecordedAt);
    expect(j.completedAt!.toISOString()).toBe(outbox[1]!.clientRecordedAt);
    expect(await prisma.installationUpdate.findFirstOrThrow({ where: { toStatus: 'COMPLETED' } })).toMatchObject({ dependsOnKey: outbox[0]!.idempotencyKey });
    expect(res.body.data.serverTime).toEqual(expect.any(String));
  });

  it('activates the subscription when the synced completion meets an already-paid invoice', async () => {
    const w = await world();
    await markPaid(w.subscriptionId);
    const res = await sync(w.engineer, offlineVisit(w.jobId));
    expect(res.body.data.results[1].activated).toBe(true);
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: w.subscriptionId } })).status).toBe('ACTIVE');
  });

  it('a re-sent batch (response lost on a bad network) replays stored results and changes nothing', async () => {
    const w = await world();
    const outbox = offlineVisit(w.jobId);
    const first = await sync(w.engineer, outbox);
    const again = await sync(w.engineer, outbox);

    expect(again.status).toBe(200);
    expect(again.body.data.results.map((r: { outcome: string; replayed: boolean }) => [r.outcome, r.replayed])).toEqual([['APPLIED', true], ['APPLIED', true]]);
    expect(again.body.data.results.map((r: { updateId: string }) => r.updateId)).toEqual(first.body.data.results.map((r: { updateId: string }) => r.updateId));
    expect((await job(w.jobId)).version).toBe(4);
    expect(await prisma.installationUpdate.count()).toBe(2);
    expect(await prisma.auditLog.count({ where: { action: 'installation_job.completed' } })).toBe(1);
  });

  it('the same batch sent twice at the same moment is still applied exactly once', async () => {
    const w = await world();
    const outbox = offlineVisit(w.jobId);
    const [a, b] = await Promise.all([sync(w.engineer, outbox), sync(w.engineer, outbox)]);

    for (const res of [a, b]) {
      expect(res.status).toBe(200);
      expect(res.body.data.results.map((r: { outcome: string }) => r.outcome)).toEqual(['APPLIED', 'APPLIED']);
    }
    expect((await job(w.jobId)).version).toBe(4);
    expect(await prisma.installationUpdate.count()).toBe(2);
    expect(await prisma.auditLog.count({ where: { action: 'installation_job.started' } })).toBe(1);
  });
});

describe('POST /sync/installation-updates: conflicts from changes made while offline', () => {
  it('office cancelled the job while the engineer was offline: both updates are CONFLICT JOB_CANCELLED', async () => {
    const w = await world();
    const outbox = offlineVisit(w.jobId);
    await request(app).post(`/api/v1/installation-jobs/${w.jobId}/cancel`).set(auth(w.admin)).send({ version: 2, reason: 'Customer called to cancel' });

    const res = await sync(w.engineer, outbox);
    expect(res.body.data.results.map((r: { outcome: string; reason: string; retry: boolean }) => [r.outcome, r.reason, r.retry]))
      .toEqual([['CONFLICT', 'JOB_CANCELLED', false], ['CONFLICT', 'JOB_CANCELLED', false]]);
    expect(await job(w.jobId)).toMatchObject({ status: 'CANCELLED', startedAt: null, completedAt: null, version: 3 });
    // The cancelled job is in the refreshed list so the device can show why.
    expect(res.body.data.jobs).toEqual([expect.objectContaining({ id: w.jobId, status: 'CANCELLED', cancellationReason: 'Customer called to cancel' })]);
  });

  it('office changed the job while offline: STALE_VERSION, and the dependent update is not applied either', async () => {
    const w = await world();
    const outbox = offlineVisit(w.jobId);
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
    await request(app).post(`/api/v1/installation-jobs/${w.jobId}/assign`).set(auth(w.admin)).send({ engineerId: w.engineer.id, version: 2, scheduledAt: tomorrow });

    const res = await sync(w.engineer, outbox);
    expect(res.body.data.results.map((r: { outcome: string; reason: string }) => [r.outcome, r.reason]))
      .toEqual([['CONFLICT', 'STALE_VERSION'], ['CONFLICT', 'DEPENDENCY_NOT_APPLIED']]);
    expect(res.body.data.results[1].message).toMatch(/depends on was not applied/);
    expect(await job(w.jobId)).toMatchObject({ status: 'ASSIGNED', version: 3 });
    expect(res.body.data.jobs[0]).toMatchObject({ id: w.jobId, version: 3, scheduledAt: tomorrow });
  });

  it('job reassigned while offline: REJECTED NOT_ASSIGNED and the job leaves the engineer\'s list', async () => {
    const w = await world();
    const second = await createUser(Role.FIELD_ENGINEER, { branchId: w.branch.id });
    await request(app).post(`/api/v1/installation-jobs/${w.jobId}/assign`).set(auth(w.admin)).send({ engineerId: second.id, version: 2 });

    const res = await sync(w.engineer, offlineVisit(w.jobId).slice(0, 1));
    expect(res.body.data.results[0]).toMatchObject({ outcome: 'REJECTED', reason: 'NOT_ASSIGNED', retry: false });
    expect(res.body.data.jobs).toEqual([]);
  });
});

describe('POST /sync/installation-updates: dependencies and mixed batches', () => {
  it('defers an update whose dependency has not arrived (nothing stored), then applies it on a later sync', async () => {
    const w = await world();
    const [start, done] = offlineVisit(w.jobId);

    // Out of order: "completed" first. It is deferred, "start" is applied.
    const first = await sync(w.engineer, [done!, start!]);
    expect(first.body.data.results.map((r: { outcome: string; reason: string | null; retry: boolean }) => [r.outcome, r.reason, r.retry]))
      .toEqual([['DEFERRED', 'DEPENDENCY_MISSING', true], ['APPLIED', null, false]]);
    expect(await prisma.installationUpdate.count()).toBe(1);

    const second = await sync(w.engineer, [done!]);
    expect(second.body.data.results[0]).toMatchObject({ outcome: 'APPLIED', replayed: false });
    expect((await job(w.jobId)).status).toBe('COMPLETED');
  });

  it('processes each item on its own: one bad item does not affect the others', async () => {
    const w = await world();
    const other = await addAssignedJob(w.branch.id, w.admin, w.engineer);
    const second = await createUser(Role.FIELD_ENGINEER, { branchId: w.branch.id });
    await request(app).post(`/api/v1/installation-jobs/${other.jobId}/assign`).set(auth(w.admin)).send({ engineerId: second.id, version: 2 });

    const res = await sync(w.engineer, [
      offlineVisit(w.jobId)[0]!,
      { ...offlineVisit(other.jobId)[0]! }, // reassigned meanwhile
      { ...offlineVisit(randomUUID())[0]! }, // unknown job
    ]);
    expect(res.status).toBe(200);
    expect(res.body.data.results.map((r: { outcome: string; reason: string | null }) => [r.outcome, r.reason]))
      .toEqual([['APPLIED', null], ['REJECTED', 'NOT_ASSIGNED'], ['REJECTED', 'JOB_NOT_FOUND']]);
    expect(res.body.data.summary).toEqual({ APPLIED: 1, REJECTED: 2 });
    expect((await job(w.jobId)).status).toBe('IN_PROGRESS');
  });

  it('reports a key reused for a different update as REJECTED IDEMPOTENCY_KEY_REUSED', async () => {
    const w = await world();
    const [start] = offlineVisit(w.jobId);
    await sync(w.engineer, [start!]);
    const res = await sync(w.engineer, [{ ...start!, toStatus: 'FAILED', failureReason: 'Changed my mind' }]);
    expect(res.body.data.results[0]).toMatchObject({ outcome: 'REJECTED', reason: 'IDEMPOTENCY_KEY_REUSED', retry: false });

    // Same key, same fields, but now claims a dependency: also a different update.
    const sneaky = await sync(w.engineer, [{ ...start!, dependsOnKey: `other-${randomUUID()}` }]);
    expect(sneaky.body.data.results[0]).toMatchObject({ outcome: 'REJECTED', reason: 'IDEMPOTENCY_KEY_REUSED' });
  });

  it('a crash half-way rolls back only the failing item; re-sending the batch completes it without double-applying', async () => {
    const w = await world();
    await markPaid(w.subscriptionId);
    const outbox = offlineVisit(w.jobId);
    const spy = jest.spyOn(activation, 'tryActivate').mockRejectedValueOnce(new Error('simulated crash'));

    const crashed = await sync(w.engineer, outbox);
    expect(crashed.status).toBe(500);
    expect(await job(w.jobId)).toMatchObject({ status: 'IN_PROGRESS', version: 3 }); // item 1 kept, item 2 rolled back
    expect(await prisma.installationUpdate.count()).toBe(1);
    spy.mockRestore();

    const retry = await sync(w.engineer, outbox);
    expect(retry.body.data.results.map((r: { outcome: string; replayed: boolean }) => [r.outcome, r.replayed])).toEqual([['APPLIED', true], ['APPLIED', false]]);
    expect(await job(w.jobId)).toMatchObject({ status: 'COMPLETED', version: 4 });
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: w.subscriptionId } })).status).toBe('ACTIVE');
  });
});

describe('POST /sync/installation-updates: pull, validation and access', () => {
  it('an empty batch returns the engineer\'s open jobs only', async () => {
    const w = await world();
    const done = await addAssignedJob(w.branch.id, w.admin, w.engineer);
    await sync(w.engineer, offlineVisit(done.jobId)); // completed: no longer open
    const cancelled = await addAssignedJob(w.branch.id, w.admin, w.engineer);
    await request(app).post(`/api/v1/installation-jobs/${cancelled.jobId}/cancel`).set(auth(w.admin)).send({ version: 2, reason: 'Not needed' });
    const colleague = await createUser(Role.FIELD_ENGINEER, { branchId: w.branch.id });
    await addAssignedJob(w.branch.id, w.admin, colleague);

    const res = await sync(w.engineer, []);
    expect(res.status).toBe(200);
    expect(res.body.data.results).toEqual([]);
    expect(res.body.data.jobs.map((j: { id: string }) => j.id)).toEqual([w.jobId]);
    expect(res.body.data.jobs[0].subscription.address.line1).toBeDefined(); // what the engineer needs offline
  });

  it('validates the batch', async () => {
    const w = await world();
    const [start, done] = offlineVisit(w.jobId);
    const bad = async (updates: object[]) => (await sync(w.engineer, updates)).status;

    expect(await bad([start!, start!])).toBe(400); // duplicate key in batch
    expect(await bad([{ ...done!, dependsOnKey: done!.idempotencyKey }])).toBe(400); // depends on itself
    expect(await bad([{ ...start!, toStatus: 'FAILED' }])).toBe(400); // failure reason missing
    expect(await bad([{ ...start!, jobId: 'nope' }])).toBe(400);
    expect(await bad(Array.from({ length: 51 }, (_, i) => ({ ...start!, idempotencyKey: `key-${i}-${randomUUID()}` })))).toBe(400);
    const res = await sync(w.engineer, [{ ...start!, toStatus: 'FAILED' }]);
    expect(res.body.error.details).toEqual([expect.objectContaining({ path: 'updates.0.failureReason' })]);
    expect((await request(app).post('/api/v1/sync/installation-updates').set(auth(w.engineer)).send({})).status).toBe(400);
    expect(await prisma.installationUpdate.count()).toBe(0);
  });

  it('is for field engineers only', async () => {
    const w = await world();
    expect((await sync(w.admin, [])).status).toBe(403);
    expect((await sync(w.customerUser, [])).status).toBe(403);
    expect((await request(app).post('/api/v1/sync/installation-updates').send({ updates: [] })).status).toBe(401);
  });
});

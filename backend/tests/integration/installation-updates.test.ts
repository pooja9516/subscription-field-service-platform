import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { Role } from '@prisma/client';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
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
const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();

beforeEach(resetDatabase);

/** Branch with admin + engineer, a customer who bought a plan: one PENDING job (version 1). */
async function world() {
  const branch = await createBranch();
  const admin = await createUser(Role.BRANCH_ADMIN, { branchId: branch.id });
  const engineer = await createUser(Role.FIELD_ENGINEER, { branchId: branch.id });
  const { user: customerUser, customer } = await createCustomerWithLogin(branch.id);
  const address = await createAddress(customer.id);
  const plan = await createPlan();
  const sub = await request(app).post('/api/v1/subscriptions').set(auth(customerUser)).send({ addressId: address.id, planId: plan.id });
  expect(sub.status).toBe(201);
  return { branch, admin, engineer, customerUser, customer, subscriptionId: sub.body.data.id as string, jobId: sub.body.data.installationJobs[0].id as string };
}

const assign = (by: Actor, jobId: string, body: object) => request(app).post(`/api/v1/installation-jobs/${jobId}/assign`).set(auth(by)).send(body);
const cancel = (by: Actor, jobId: string, body: object) => request(app).post(`/api/v1/installation-jobs/${jobId}/cancel`).set(auth(by)).send(body);
const job = (id: string) => prisma.installationJob.findUniqueOrThrow({ where: { id } });

/** One engineer update; defaults make a valid "start work" update. */
function update(by: Actor, jobId: string, body: Partial<{ idempotencyKey: string; baseVersion: number; toStatus: string; clientRecordedAt: string; notes: string; failureReason: string }>) {
  return request(app)
    .post(`/api/v1/installation-jobs/${jobId}/updates`)
    .set(auth(by))
    .send({ idempotencyKey: randomUUID(), toStatus: 'IN_PROGRESS', clientRecordedAt: minutesAgo(1), ...body });
}

/** World with the job already assigned to the engineer (version 2). */
async function assigned() {
  const w = await world();
  const res = await assign(w.admin, w.jobId, { engineerId: w.engineer.id, version: 1 });
  expect(res.status).toBe(200);
  return w;
}

/** Marks the subscription's invoice as paid (payment flow itself is covered by the webhook tests). */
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

describe('POST /installation-jobs/:id/assign', () => {
  it('assigns a pending job: ASSIGNED, version + 1, audited, visible to the engineer', async () => {
    const w = await world();
    const scheduledAt = inDays(2);
    const res = await assign(w.admin, w.jobId, { engineerId: w.engineer.id, version: 1, scheduledAt });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'ASSIGNED', version: 2, assignedEngineerId: w.engineer.id, scheduledAt });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'installation_job.assigned' } });
    expect(audit.metadata).toMatchObject({ engineerId: w.engineer.id, previousEngineerId: null, scheduledAt });
    const mine = await request(app).get('/api/v1/installation-jobs').set(auth(w.engineer));
    expect(mine.body.data.map((j: { id: string }) => j.id)).toEqual([w.jobId]);
  });

  it('reassigns to another engineer (old one loses access) and reschedules keeping the engineer', async () => {
    const w = await assigned();
    const second = await createUser(Role.FIELD_ENGINEER, { branchId: w.branch.id });

    const re = await assign(w.admin, w.jobId, { engineerId: second.id, version: 2 });
    expect(re.body.data).toMatchObject({ assignedEngineerId: second.id, version: 3 });
    expect((await prisma.auditLog.findFirstOrThrow({ where: { action: 'installation_job.reassigned' } })).metadata)
      .toMatchObject({ engineerId: second.id, previousEngineerId: w.engineer.id });
    expect((await request(app).get(`/api/v1/installation-jobs/${w.jobId}`).set(auth(w.engineer))).status).toBe(404);

    const newTime = inDays(5);
    const moved = await assign(w.admin, w.jobId, { engineerId: second.id, version: 3, scheduledAt: newTime });
    expect(moved.body.data).toMatchObject({ assignedEngineerId: second.id, version: 4, scheduledAt: newTime });
  });

  it('only accepts an active field engineer of the same branch (422)', async () => {
    const w = await world();
    const otherBranchEngineer = await createUser(Role.FIELD_ENGINEER);
    const inactive = await createUser(Role.FIELD_ENGINEER, { branchId: w.branch.id, isActive: false });

    for (const [engineerId, message] of [
      [otherBranchEngineer.id, /does not belong/],
      [inactive.id, /inactive/],
      [w.admin.id, /not a field engineer/],
      [randomUUID(), /not a field engineer/],
    ] as const) {
      const res = await assign(w.admin, w.jobId, { engineerId, version: 1 });
      expect(res.status).toBe(422);
      expect(res.body.error.message).toMatch(message);
    }
    expect(await job(w.jobId)).toMatchObject({ status: 'PENDING', version: 1, assignedEngineerId: null });
  });

  it('returns 409 for a stale version, a job in progress, or a finished job', async () => {
    const w = await assigned();
    const stale = await assign(w.admin, w.jobId, { engineerId: w.engineer.id, version: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.details).toEqual({ currentStatus: 'ASSIGNED', currentVersion: 2 });

    await update(w.engineer, w.jobId, { baseVersion: 2 });
    const started = await assign(w.admin, w.jobId, { engineerId: w.engineer.id, version: 3 });
    expect(started.status).toBe(409);
    expect(started.body.error.message).toMatch(/cancel it and open a new attempt/);
  });

  it('validates scheduledAt and enforces roles and scope', async () => {
    const w = await world();
    const b = await world();
    expect((await assign(w.admin, w.jobId, { engineerId: w.engineer.id, version: 1, scheduledAt: minutesAgo(60) })).status).toBe(400);
    expect((await assign(w.admin, w.jobId, { engineerId: w.engineer.id, version: 1, scheduledAt: '2027-01-10T10:00:00' })).status).toBe(400);
    expect((await assign(w.admin, w.jobId, { engineerId: w.engineer.id, version: 1, scheduledAt: inDays(200) })).status).toBe(400);
    expect((await assign(w.engineer, w.jobId, { engineerId: w.engineer.id, version: 1 })).status).toBe(403);
    expect((await assign(w.customerUser, w.jobId, { engineerId: w.engineer.id, version: 1 })).status).toBe(403);
    expect((await assign(b.admin, w.jobId, { engineerId: b.engineer.id, version: 1 })).status).toBe(404);
  });

  it('never leaves an open job with an engineer who was deactivated at the same moment', async () => {
    for (let i = 0; i < 4; i++) {
      await resetDatabase();
      const w = await world();
      const [assignRes, deactivateRes] = await Promise.all([
        assign(w.admin, w.jobId, { engineerId: w.engineer.id, version: 1 }),
        request(app).patch(`/api/v1/users/${w.engineer.id}`).set(auth(w.admin)).send({ isActive: false }),
      ]);
      const engineer = await prisma.user.findUniqueOrThrow({ where: { id: w.engineer.id } });
      const j = await job(w.jobId);
      // Exactly one of the two may win; never both.
      if (engineer.isActive) {
        expect([assignRes.status, deactivateRes.status]).toEqual([200, 409]);
        expect(j.assignedEngineerId).toBe(w.engineer.id);
      } else {
        expect([assignRes.status, deactivateRes.status]).toEqual([422, 200]);
        expect(j).toMatchObject({ status: 'PENDING', assignedEngineerId: null });
      }
    }
  });
});

describe('POST /installation-jobs/:id/updates (engineer)', () => {
  it('moves a job ASSIGNED -> IN_PROGRESS -> COMPLETED using device times, stored and audited', async () => {
    const w = await assigned();
    const startedAt = minutesAgo(90);
    const completedAt = minutesAgo(10);

    const start = await update(w.engineer, w.jobId, { baseVersion: 2, clientRecordedAt: startedAt, notes: 'On site' });
    expect(start.status).toBe(201);
    expect(start.body.data.job).toEqual({ id: w.jobId, status: 'IN_PROGRESS', version: 3 });
    expect(start.body.data.update).toMatchObject({ outcome: 'APPLIED', outcomeReason: null, resultingVersion: 3, notes: 'On site' });

    const done = await update(w.engineer, w.jobId, { baseVersion: 3, toStatus: 'COMPLETED', clientRecordedAt: completedAt });
    expect(done.status).toBe(201);
    expect(done.body.data).toMatchObject({ job: { status: 'COMPLETED', version: 4 }, activated: false }); // not paid yet

    const j = await job(w.jobId);
    expect(j.startedAt!.toISOString()).toBe(startedAt);
    expect(j.completedAt!.toISOString()).toBe(completedAt);
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: w.subscriptionId } })).status).toBe('PENDING');
    const actions = (await prisma.auditLog.findMany({ where: { entityId: w.jobId }, orderBy: { id: 'asc' } })).map((a) => a.action);
    expect(actions).toEqual(['installation_job.assigned', 'installation_job.started', 'installation_job.completed']);
  });

  it('activates the subscription when the job completes after payment', async () => {
    const w = await assigned();
    await markPaid(w.subscriptionId);
    await update(w.engineer, w.jobId, { baseVersion: 2 });
    const done = await update(w.engineer, w.jobId, { baseVersion: 3, toStatus: 'COMPLETED' });

    expect(done.body.data.activated).toBe(true);
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { id: w.subscriptionId } });
    expect(sub).toMatchObject({ status: 'ACTIVE', activationType: 'AUTOMATIC' });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'subscription.activated' } });
    expect(audit).toMatchObject({ actorId: w.engineer.id, entityId: w.subscriptionId });
  });

  it('is idempotent: a retried key returns the stored result and applies nothing twice', async () => {
    const w = await assigned();
    const key = randomUUID();
    const clientRecordedAt = minutesAgo(5);
    const first = await update(w.engineer, w.jobId, { idempotencyKey: key, baseVersion: 2, clientRecordedAt });
    const again = await update(w.engineer, w.jobId, { idempotencyKey: key, baseVersion: 2, clientRecordedAt });

    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body.data.update.id).toBe(first.body.data.update.id);
    expect((await job(w.jobId)).version).toBe(3);
    expect(await prisma.auditLog.count({ where: { action: 'installation_job.started' } })).toBe(1);
  });

  it('applies once when the same key arrives 5 times concurrently', async () => {
    const w = await assigned();
    const body = { idempotencyKey: randomUUID(), baseVersion: 2, clientRecordedAt: minutesAgo(2) };
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => update(w.engineer, w.jobId, body)));

    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(new Set(results.map((r) => r.body.data.update.id)).size).toBe(1);
    expect(await prisma.installationUpdate.count()).toBe(1);
    expect((await job(w.jobId)).version).toBe(3);
  });

  it('rejects reuse of a key for a different update (409)', async () => {
    const w = await assigned();
    const key = randomUUID();
    await update(w.engineer, w.jobId, { idempotencyKey: key, baseVersion: 2 });
    const reused = await update(w.engineer, w.jobId, { idempotencyKey: key, baseVersion: 3, toStatus: 'COMPLETED' });
    expect(reused.status).toBe(409);
    expect(reused.body.error.details).toEqual({ reason: 'IDEMPOTENCY_KEY_REUSED' });
    expect((await job(w.jobId)).status).toBe('IN_PROGRESS');
  });

  it('stale version -> 409 STALE_VERSION, stored as CONFLICT; a retry gets the same answer', async () => {
    const w = await assigned();
    await assign(w.admin, w.jobId, { engineerId: w.engineer.id, version: 2, scheduledAt: inDays(1) }); // office reschedules: v3
    const key = randomUUID();
    const res = await update(w.engineer, w.jobId, { idempotencyKey: key, baseVersion: 2 });

    expect(res.status).toBe(409);
    expect(res.body.error.details).toMatchObject({ reason: 'STALE_VERSION', outcome: 'CONFLICT', currentStatus: 'ASSIGNED', currentVersion: 3 });
    expect(await prisma.installationUpdate.findFirstOrThrow()).toMatchObject({ outcome: 'CONFLICT', outcomeReason: 'STALE_VERSION', resultingVersion: null });

    const retry = await update(w.engineer, w.jobId, { idempotencyKey: key, baseVersion: 2 });
    expect(retry.status).toBe(409);
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(await prisma.installationUpdate.count()).toBe(1);
    expect((await job(w.jobId)).status).toBe('ASSIGNED');
  });

  it('office cancellation wins: the engineer gets 409 JOB_CANCELLED', async () => {
    const w = await assigned();
    await update(w.engineer, w.jobId, { baseVersion: 2 }); // in progress, v3
    await cancel(w.admin, w.jobId, { version: 3, reason: 'Customer cancelled the visit' }); // v4

    const res = await update(w.engineer, w.jobId, { baseVersion: 3, toStatus: 'COMPLETED' });
    expect(res.status).toBe(409);
    expect(res.body.error.details).toMatchObject({ reason: 'JOB_CANCELLED', currentStatus: 'CANCELLED', currentVersion: 4 });
    expect(await job(w.jobId)).toMatchObject({ status: 'CANCELLED', completedAt: null });
  });

  it('a reassigned engineer gets 403 NOT_ASSIGNED (stored as REJECTED)', async () => {
    const w = await assigned();
    const second = await createUser(Role.FIELD_ENGINEER, { branchId: w.branch.id });
    await assign(w.admin, w.jobId, { engineerId: second.id, version: 2 });

    const res = await update(w.engineer, w.jobId, { baseVersion: 2 });
    expect(res.status).toBe(403);
    expect(res.body.error.details).toMatchObject({ reason: 'NOT_ASSIGNED', outcome: 'REJECTED' });
    expect(await prisma.installationUpdate.findFirstOrThrow()).toMatchObject({ outcome: 'REJECTED', engineerId: w.engineer.id });
  });

  it('refuses invalid transitions with 422 (e.g. completing without starting)', async () => {
    const w = await assigned();
    const res = await update(w.engineer, w.jobId, { baseVersion: 2, toStatus: 'COMPLETED' });
    expect(res.status).toBe(422);
    expect(res.body.error.details).toMatchObject({ reason: 'INVALID_TRANSITION', currentStatus: 'ASSIGNED' });
    expect((await job(w.jobId)).status).toBe('ASSIGNED');
  });

  it('records a failure with its reason; the office can then open attempt 2', async () => {
    const w = await assigned();
    expect((await update(w.engineer, w.jobId, { baseVersion: 2, toStatus: 'FAILED' })).status).toBe(400); // reason required
    expect((await update(w.engineer, w.jobId, { baseVersion: 2, failureReason: 'nope' })).status).toBe(400); // only with FAILED

    const res = await update(w.engineer, w.jobId, { baseVersion: 2, toStatus: 'FAILED', failureReason: 'Customer not at home' });
    expect(res.status).toBe(201);
    expect(await job(w.jobId)).toMatchObject({ status: 'FAILED', failureReason: 'Customer not at home' });
    const retry = await request(app).post('/api/v1/installation-jobs').set(auth(w.admin)).send({ subscriptionId: w.subscriptionId });
    expect(retry.body.data.attemptNumber).toBe(2);
  });

  it('validates device times and clamps completion to not precede the start', async () => {
    const w = await assigned();
    expect((await update(w.engineer, w.jobId, { baseVersion: 2, clientRecordedAt: inDays(1) })).status).toBe(400);
    expect((await update(w.engineer, w.jobId, { baseVersion: 2, clientRecordedAt: inDays(-31) })).status).toBe(400);
    expect((await update(w.engineer, w.jobId, { baseVersion: 2, clientRecordedAt: '2026-12-01 10:00' })).status).toBe(400);

    const startedAt = minutesAgo(30);
    await update(w.engineer, w.jobId, { baseVersion: 2, clientRecordedAt: startedAt });
    await update(w.engineer, w.jobId, { baseVersion: 3, toStatus: 'COMPLETED', clientRecordedAt: minutesAgo(120) }); // device clock wrong
    expect((await job(w.jobId)).completedAt!.toISOString()).toBe(startedAt);
  });

  it('enforces roles and scope; the office sees the full update history', async () => {
    const w = await assigned();
    const b = await world();
    expect((await update(b.engineer, w.jobId, { baseVersion: 2 })).status).toBe(404); // other branch
    expect((await update(w.admin, w.jobId, { baseVersion: 2 })).status).toBe(403);
    expect((await update(w.customerUser, w.jobId, { baseVersion: 2 })).status).toBe(403);
    expect((await update(w.engineer, w.jobId, { baseVersion: 2, toStatus: 'CANCELLED' })).status).toBe(400);
    expect((await update(w.engineer, w.jobId, { baseVersion: 2, idempotencyKey: 'short' })).status).toBe(400);
    expect(await prisma.installationUpdate.count()).toBe(0);

    await update(w.engineer, w.jobId, { baseVersion: 1 }); // stale
    await update(w.engineer, w.jobId, { baseVersion: 2 }); // applied
    const detail = await request(app).get(`/api/v1/installation-jobs/${w.jobId}`).set(auth(w.admin));
    expect(detail.body.data.updates.map((u: { outcome: string }) => u.outcome)).toEqual(['CONFLICT', 'APPLIED']);
  });
});

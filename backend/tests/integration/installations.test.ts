import request from 'supertest';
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
const auth = (user: { id: string; role: Role }) => ({ Authorization: `Bearer ${tokenFor(user)}` });

beforeEach(resetDatabase);

/** A branch with an admin, an engineer and a customer who bought a plan: one PENDING job (attempt 1). */
async function world() {
  const branch = await createBranch();
  const admin = await createUser(Role.BRANCH_ADMIN, { branchId: branch.id });
  const engineer = await createUser(Role.FIELD_ENGINEER, { branchId: branch.id });
  const { user: customerUser, customer } = await createCustomerWithLogin(branch.id);
  const address = await createAddress(customer.id);
  const plan = await createPlan();
  const sub = await request(app).post('/api/v1/subscriptions').set(auth(customerUser)).send({ addressId: address.id, planId: plan.id });
  expect(sub.status).toBe(201);
  const subscriptionId = sub.body.data.id as string;
  const jobId = sub.body.data.installationJobs[0].id as string;
  return { branch, admin, engineer, customerUser, customer, subscriptionId, jobId };
}

const setJob = (id: string, data: object) => prisma.installationJob.update({ where: { id }, data });
const assign = (id: string, engineerId: string) => setJob(id, { status: 'ASSIGNED', assignedEngineerId: engineerId, version: 2 });
const fail = (id: string, engineerId: string) =>
  setJob(id, { status: 'FAILED', assignedEngineerId: engineerId, failureReason: 'Wall not suitable', version: 4 });

const list = (user: { id: string; role: Role }, query = '') => request(app).get(`/api/v1/installation-jobs${query}`).set(auth(user));
const get = (user: { id: string; role: Role }, id: string) => request(app).get(`/api/v1/installation-jobs/${id}`).set(auth(user));
const create = (user: { id: string; role: Role }, body: object) => request(app).post('/api/v1/installation-jobs').set(auth(user)).send(body);
const cancel = (user: { id: string; role: Role }, id: string, body: object) =>
  request(app).post(`/api/v1/installation-jobs/${id}/cancel`).set(auth(user)).send(body);

describe('GET /installation-jobs: role scope', () => {
  it('branch admins see only their branch; filters cannot widen the scope; super admin sees all', async () => {
    const a = await world();
    const b = await world();
    const superAdmin = await createUser(Role.SUPER_ADMIN);

    const own = await list(a.admin);
    expect(own.status).toBe(200);
    expect(own.body.data.map((j: { id: string }) => j.id)).toEqual([a.jobId]);
    expect(own.body.meta.total).toBe(1);
    expect((await list(a.admin, `?branchId=${b.branch.id}`)).body.data).toEqual([]);
    expect((await get(a.admin, b.jobId)).status).toBe(404);

    expect((await list(superAdmin)).body.meta.total).toBe(2);
  });

  it('engineers see only jobs assigned to them, including ones cancelled since', async () => {
    const a = await world();
    const other = await world();
    await assign(a.jobId, a.engineer.id);
    await assign(other.jobId, other.engineer.id);

    expect((await list(a.engineer)).body.data.map((j: { id: string }) => j.id)).toEqual([a.jobId]);
    expect((await get(a.engineer, other.jobId)).status).toBe(404);

    // Unassigned job in the engineer's own branch: still not visible.
    const c = await world();
    const sameBranchEngineer = await createUser(Role.FIELD_ENGINEER, { branchId: c.branch.id });
    expect((await list(sameBranchEngineer)).body.data).toEqual([]);

    await cancel(a.admin, a.jobId, { version: 2, reason: 'Customer asked to postpone' });
    const after = await get(a.engineer, a.jobId);
    expect(after.status).toBe(200);
    expect(after.body.data).toMatchObject({ status: 'CANCELLED', version: 3, cancellationReason: 'Customer asked to postpone' });
  });

  it('engineers get what they need on site: customer contact and address', async () => {
    const a = await world();
    await assign(a.jobId, a.engineer.id);
    const res = await get(a.engineer, a.jobId);
    expect(res.body.data.subscription.customer).toMatchObject({ id: a.customer.id, fullName: a.customer.fullName });
    expect(res.body.data.subscription.address.line1).toBeDefined();
    expect(res.body.data.updates).toEqual([]);
  });

  it('customers see their own jobs in a reduced view (no notes, version, contact data)', async () => {
    const a = await world();
    const b = await world();
    await setJob(a.jobId, { notes: 'Gate code 4411, dog in garden' });
    await assign(a.jobId, a.engineer.id);

    const res = await list(a.customerUser);
    expect(res.body.data).toHaveLength(1);
    const job = res.body.data[0];
    expect(job).toMatchObject({ id: a.jobId, attemptNumber: 1, status: 'ASSIGNED', assignedEngineer: { fullName: a.engineer.fullName } });
    for (const hidden of ['notes', 'version', 'assignedEngineerId', 'failureReason', 'cancellationReason']) {
      expect(job).not.toHaveProperty(hidden);
    }
    expect(job.assignedEngineer).not.toHaveProperty('phone');
    expect(JSON.stringify(res.body)).not.toContain('Gate code');
    expect((await get(a.customerUser, b.jobId)).status).toBe(404);
  });
});

describe('GET /installation-jobs: filters', () => {
  it('filters by status, assignment and scheduled day range (inclusive)', async () => {
    const a = await world();
    const b = await world(); // different branch; super admin sees both
    const superAdmin = await createUser(Role.SUPER_ADMIN);
    await setJob(a.jobId, { status: 'ASSIGNED', assignedEngineerId: a.engineer.id, scheduledAt: new Date('2027-01-10T15:30:00Z') });

    const ids = async (q: string) => (await list(superAdmin, q)).body.data.map((j: { id: string }) => j.id);
    expect(await ids('?unassigned=true')).toEqual([b.jobId]);
    expect(await ids('?unassigned=false')).toEqual([a.jobId]);
    expect(await ids('?status=ASSIGNED')).toEqual([a.jobId]);
    expect(await ids(`?assignedEngineerId=${a.engineer.id}`)).toEqual([a.jobId]);
    expect(await ids(`?assignedEngineerId=${a.engineer.id}&unassigned=true`)).toEqual([]); // both apply
    expect(await ids('?scheduledFrom=2027-01-10&scheduledTo=2027-01-10')).toEqual([a.jobId]);
    expect(await ids('?scheduledFrom=2027-01-11')).toEqual([]);
    expect(await ids(`?customerId=${b.customer.id}`)).toEqual([b.jobId]);
  });

  it('rejects invalid filters with 400', async () => {
    const a = await world();
    expect((await list(a.admin, '?scheduledFrom=2027-02-01&scheduledTo=2027-01-01')).status).toBe(400);
    expect((await list(a.admin, '?status=DONE')).status).toBe(400);
    expect((await list(a.admin, '?subscriptionId=not-a-uuid')).status).toBe(400);
  });
});

describe('POST /installation-jobs (new attempt)', () => {
  it('opens attempt 2 after a failed attempt and keeps the failed one as history', async () => {
    const a = await world();
    await fail(a.jobId, a.engineer.id);

    const res = await create(a.admin, { subscriptionId: a.subscriptionId, notes: 'Bring longer bracket' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ subscriptionId: a.subscriptionId, attemptNumber: 2, status: 'PENDING', version: 1, notes: 'Bring longer bracket' });

    const jobs = await prisma.installationJob.findMany({ where: { subscriptionId: a.subscriptionId }, orderBy: { attemptNumber: 'asc' } });
    expect(jobs.map((j) => [j.attemptNumber, j.status])).toEqual([[1, 'FAILED'], [2, 'PENDING']]);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'installation_job.created' } });
    expect(audit).toMatchObject({ actorId: a.admin.id, entityId: res.body.data.id, branchId: a.branch.id });
    expect(audit.metadata).toMatchObject({ attemptNumber: 2, previousJobId: a.jobId, previousStatus: 'FAILED' });
  });

  it('opens a new attempt after an office cancellation', async () => {
    const a = await world();
    await cancel(a.admin, a.jobId, { version: 1, reason: 'Customer unavailable' });
    const res = await create(a.admin, { subscriptionId: a.subscriptionId });
    expect(res.status).toBe(201);
    expect(res.body.data.attemptNumber).toBe(2);
  });

  it('refuses while a job is open, after completion, and for non-pending subscriptions', async () => {
    const a = await world();
    const open = await create(a.admin, { subscriptionId: a.subscriptionId });
    expect(open.status).toBe(409);
    expect(open.body.error.details).toEqual({ jobId: a.jobId });

    await setJob(a.jobId, { status: 'COMPLETED', assignedEngineerId: a.engineer.id, completedAt: new Date() });
    expect((await create(a.admin, { subscriptionId: a.subscriptionId })).body.error.message).toMatch(/already completed/);

    const b = await world();
    await request(app).post(`/api/v1/subscriptions/${b.subscriptionId}/cancel`).set(auth(b.admin)).send({ reason: 'Moved away' });
    const cancelledSub = await create(b.admin, { subscriptionId: b.subscriptionId });
    expect(cancelledSub.status).toBe(409);
    expect(cancelledSub.body.error.message).toMatch(/cancelled subscription/);
  });

  it('refuses for a customer in an inactive branch (422)', async () => {
    const a = await world();
    await fail(a.jobId, a.engineer.id);
    await prisma.branch.update({ where: { id: a.branch.id }, data: { isActive: false } });
    const superAdmin = await createUser(Role.SUPER_ADMIN);
    const res = await create(superAdmin, { subscriptionId: a.subscriptionId });
    expect(res.status).toBe(422);
  });

  it('creates exactly one attempt when the office double-submits concurrently', async () => {
    const a = await world();
    await fail(a.jobId, a.engineer.id);
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => create(a.admin, { subscriptionId: a.subscriptionId })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(4);
    expect(await prisma.installationJob.count({ where: { subscriptionId: a.subscriptionId } })).toBe(2);
  });

  it('enforces roles and scope, and validates input', async () => {
    const a = await world();
    const b = await world();
    await fail(a.jobId, a.engineer.id);
    expect((await create(b.admin, { subscriptionId: a.subscriptionId })).status).toBe(404);
    expect((await create(a.engineer, { subscriptionId: a.subscriptionId })).status).toBe(403);
    expect((await create(a.customerUser, { subscriptionId: a.subscriptionId })).status).toBe(403);
    expect((await create(a.admin, { subscriptionId: a.subscriptionId, preferredDate: '2020-01-01' })).status).toBe(400);
    expect((await create(a.admin, { subscriptionId: a.subscriptionId, attemptNumber: 9 })).status).toBe(400); // .strict()
    expect(await prisma.installationJob.count({ where: { subscriptionId: a.subscriptionId } })).toBe(1);
  });
});

describe('POST /installation-jobs/:id/cancel', () => {
  it('cancels an assigned job, bumps its version and keeps the subscription pending', async () => {
    const a = await world();
    await assign(a.jobId, a.engineer.id);

    const res = await cancel(a.admin, a.jobId, { version: 2, reason: 'Customer rescheduling' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'CANCELLED', version: 3, cancellationReason: 'Customer rescheduling', assignedEngineerId: a.engineer.id });
    expect(res.body.data.cancelledAt).not.toBeNull();
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: a.subscriptionId } })).status).toBe('PENDING');

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'installation_job.cancelled' } });
    expect(audit.metadata).toMatchObject({ previousStatus: 'ASSIGNED', assignedEngineerId: a.engineer.id, reason: 'Customer rescheduling' });
  });

  it('can cancel a job that is in progress (engineer offline); their stale version is now outdated', async () => {
    const a = await world();
    await setJob(a.jobId, { status: 'IN_PROGRESS', assignedEngineerId: a.engineer.id, startedAt: new Date(), version: 3 });
    const res = await cancel(a.admin, a.jobId, { version: 3, reason: 'Safety issue reported' });
    expect(res.body.data).toMatchObject({ status: 'CANCELLED', version: 4 });
  });

  it('returns 409 with the current state for a stale version, changing nothing', async () => {
    const a = await world();
    await assign(a.jobId, a.engineer.id); // version 2; office still looking at version 1
    const res = await cancel(a.admin, a.jobId, { version: 1, reason: 'Customer rescheduling' });
    expect(res.status).toBe(409);
    expect(res.body.error.details).toEqual({ currentStatus: 'ASSIGNED', currentVersion: 2 });
    expect(await prisma.installationJob.findUniqueOrThrow({ where: { id: a.jobId } })).toMatchObject({ status: 'ASSIGNED', version: 2 });
    expect(await prisma.auditLog.count({ where: { action: 'installation_job.cancelled' } })).toBe(0);
  });

  it('refuses to cancel finished jobs', async () => {
    const a = await world();
    await fail(a.jobId, a.engineer.id);
    const res = await cancel(a.admin, a.jobId, { version: 4, reason: 'Too late' });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/failed installation job cannot be cancelled/);
  });

  it('applies exactly one of several concurrent cancellations', async () => {
    const a = await world();
    const results = await Promise.all([1, 2, 3].map((n) => cancel(a.admin, a.jobId, { version: 1, reason: `Attempt ${n}` })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
    expect((await prisma.installationJob.findUniqueOrThrow({ where: { id: a.jobId } })).version).toBe(2);
    expect(await prisma.auditLog.count({ where: { action: 'installation_job.cancelled' } })).toBe(1);
  });

  it('enforces roles and scope, and validates input', async () => {
    const a = await world();
    const b = await world();
    await assign(a.jobId, a.engineer.id);
    const body = { version: 2, reason: 'Not needed' };
    expect((await cancel(a.engineer, a.jobId, body)).status).toBe(403);
    expect((await cancel(a.customerUser, a.jobId, body)).status).toBe(403);
    expect((await cancel(b.admin, a.jobId, body)).status).toBe(404);
    expect((await cancel(a.admin, a.jobId, { reason: 'Not needed' })).status).toBe(400);
    expect((await cancel(a.admin, a.jobId, { version: 2, reason: 'x' })).status).toBe(400);
    expect((await prisma.installationJob.findUniqueOrThrow({ where: { id: a.jobId } })).status).toBe('ASSIGNED');
  });
});

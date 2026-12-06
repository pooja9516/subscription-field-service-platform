import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { Role } from '@prisma/client';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { addMonthsUtc } from '../../src/lib/dates';
import { paymentProvider } from '../../src/modules/billing/providers';
import type { MockPaymentProvider } from '../../src/modules/billing/providers/mock.provider';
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
const provider = paymentProvider as MockPaymentProvider;
type Actor = { id: string; role: Role };
const auth = (user: Actor) => ({ Authorization: `Bearer ${tokenFor(user)}` });

beforeEach(resetDatabase);

/** Branch with admin + engineer, two Super Admins, and a customer with a PENDING subscription. */
async function world() {
  const branch = await createBranch();
  const branchAdmin = await createUser(Role.BRANCH_ADMIN, { branchId: branch.id });
  const engineer = await createUser(Role.FIELD_ENGINEER, { branchId: branch.id });
  const superAdmin = await createUser(Role.SUPER_ADMIN);
  const otherSuperAdmin = await createUser(Role.SUPER_ADMIN);
  const { user: customerUser, customer } = await createCustomerWithLogin(branch.id);
  const address = await createAddress(customer.id);
  const plan = await createPlan({ priceMinor: 600000 });
  const sub = await request(app).post('/api/v1/subscriptions').set(auth(customerUser)).send({ addressId: address.id, planId: plan.id });
  expect(sub.status).toBe(201);
  return {
    branch, branchAdmin, engineer, superAdmin, otherSuperAdmin, customerUser,
    subscriptionId: sub.body.data.id as string,
    invoiceId: sub.body.data.invoice.id as string,
    jobId: sub.body.data.installationJobs[0].id as string,
  };
}
type World = Awaited<ReturnType<typeof world>>;

const requestOverride = (by: Actor, subscriptionId: string, reason = 'Hospital needs the service before its bank transfer clears') =>
  request(app).post('/api/v1/activation-overrides').set(auth(by)).send({ subscriptionId, reason });
const approve = (by: Actor, id: string, body: object = {}) => request(app).post(`/api/v1/activation-overrides/${id}/approve`).set(auth(by)).send(body);
const reject = (by: Actor, id: string, body: object) => request(app).post(`/api/v1/activation-overrides/${id}/reject`).set(auth(by)).send(body);
const subscription = (id: string) => prisma.subscription.findUniqueOrThrow({ where: { id } });
const activations = (subscriptionId: string) => prisma.auditLog.count({ where: { action: 'subscription.activated', entityId: subscriptionId } });

/** Customer starts checkout; returns a function that delivers the provider's "succeeded" webhook. */
async function pendingPayment(w: World) {
  const res = await request(app).post(`/api/v1/invoices/${w.invoiceId}/payments`).set(auth(w.customerUser)).set('Idempotency-Key', randomUUID()).send();
  expect(res.status).toBe(201);
  const payment = res.body.data.payment as { providerPaymentId: string; amountMinor: number };
  return () => {
    const body = JSON.stringify({ id: `evt_${randomUUID()}`, type: 'payment.succeeded', data: { paymentId: payment.providerPaymentId, amountMinor: payment.amountMinor, currency: 'INR' } });
    return request(app).post('/api/v1/webhooks/payments').set('Content-Type', 'application/json').set(provider.signWebhook(body)).send(body);
  };
}

/** Job assigned and started by the engineer; returns a function that completes it (via the real endpoint). */
async function jobInProgress(w: World) {
  await request(app).post(`/api/v1/installation-jobs/${w.jobId}/assign`).set(auth(w.branchAdmin)).send({ engineerId: w.engineer.id, version: 1 });
  const started = await request(app).post(`/api/v1/installation-jobs/${w.jobId}/updates`).set(auth(w.engineer))
    .send({ idempotencyKey: randomUUID(), baseVersion: 2, toStatus: 'IN_PROGRESS', clientRecordedAt: new Date().toISOString() });
  expect(started.status).toBe(201);
  return () => request(app).post(`/api/v1/installation-jobs/${w.jobId}/updates`).set(auth(w.engineer))
    .send({ idempotencyKey: randomUUID(), baseVersion: 3, toStatus: 'COMPLETED', clientRecordedAt: new Date().toISOString() });
}

describe('Activation override: request', () => {
  it('a branch admin raises a request that shows which conditions are missing', async () => {
    const w = await world();
    const res = await requestOverride(w.branchAdmin, w.subscriptionId);

    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      subscriptionId: w.subscriptionId, status: 'PENDING', decidedAt: null,
      requestedBy: { id: w.branchAdmin.id, role: 'BRANCH_ADMIN' },
      conditions: { paymentReceived: false, installationCompleted: false },
    });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'activation_override.requested' } });
    expect(audit.metadata).toMatchObject({ subscriptionId: w.subscriptionId, paymentReceived: false, installationCompleted: false });
  });

  it('allows only one pending request per subscription, also under concurrent clicks', async () => {
    const w = await world();
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => requestOverride(w.branchAdmin, w.subscriptionId)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(4);
    expect(await prisma.activationOverrideRequest.count()).toBe(1);
  });

  it('refuses for subscriptions that are not pending, and validates the reason', async () => {
    const w = await world();
    expect((await requestOverride(w.branchAdmin, w.subscriptionId, 'too short')).status).toBe(400);
    await request(app).post(`/api/v1/subscriptions/${w.subscriptionId}/cancel`).set(auth(w.customerUser)).send({ reason: 'Moved away' });
    const res = await requestOverride(w.branchAdmin, w.subscriptionId);
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/cancelled/);
  });

  it('is office-only and branch-scoped', async () => {
    const w = await world();
    const other = await world();
    expect((await requestOverride(w.engineer, w.subscriptionId)).status).toBe(403);
    expect((await requestOverride(w.customerUser, w.subscriptionId)).status).toBe(403);
    expect((await requestOverride(other.branchAdmin, w.subscriptionId)).status).toBe(404);

    const created = await requestOverride(w.branchAdmin, w.subscriptionId);
    expect((await request(app).get(`/api/v1/activation-overrides/${created.body.data.id}`).set(auth(other.branchAdmin))).status).toBe(404);
    expect((await request(app).get('/api/v1/activation-overrides').set(auth(other.branchAdmin))).body.data).toEqual([]);
    const queue = await request(app).get('/api/v1/activation-overrides?status=PENDING').set(auth(w.superAdmin));
    expect(queue.body.data.map((r: { id: string }) => r.id)).toEqual([created.body.data.id]);
  });
});

describe('Activation override: decision', () => {
  it('Super Admin approval activates with type OVERRIDE and records approver, time, reason and note', async () => {
    const w = await world();
    const { body } = await requestOverride(w.branchAdmin, w.subscriptionId);
    const res = await approve(w.superAdmin, body.data.id, { note: 'Approved per contract clause 4' });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'APPROVED', decidedBy: { id: w.superAdmin.id }, decisionNote: 'Approved per contract clause 4' });
    expect(res.body.data.decidedAt).not.toBeNull();

    const sub = await subscription(w.subscriptionId);
    expect(sub).toMatchObject({ status: 'ACTIVE', activationType: 'OVERRIDE', overrideRequestId: body.data.id });
    expect(sub.endDate!.toISOString()).toBe(addMonthsUtc(sub.startDate!, 12).toISOString());

    const activated = await prisma.auditLog.findFirstOrThrow({ where: { action: 'subscription.activated' } });
    expect(activated).toMatchObject({ actorId: w.superAdmin.id, entityId: w.subscriptionId });
    expect(activated.metadata).toMatchObject({
      activationType: 'OVERRIDE', overrideRequestId: body.data.id, approvedById: w.superAdmin.id, requestedById: w.branchAdmin.id,
      paymentReceived: false, installationCompleted: false,
    });
    expect(await prisma.auditLog.count({ where: { action: 'activation_override.approved' } })).toBe(1);
  });

  it('after an override, a later payment settles the invoice normally (no refund flag) and nothing activates twice', async () => {
    const w = await world();
    const deliverPayment = await pendingPayment(w);
    const complete = await jobInProgress(w);
    const { body } = await requestOverride(w.branchAdmin, w.subscriptionId);
    await approve(w.superAdmin, body.data.id);

    const paid = await deliverPayment();
    expect(paid.body.data.result).toBe('processed');
    const invoice = await prisma.invoice.findUniqueOrThrow({ where: { id: w.invoiceId } });
    expect(invoice.status).toBe('PAID');
    expect(await prisma.payment.findFirstOrThrow()).toMatchObject({ status: 'SUCCEEDED', refundRequired: false });

    const done = await complete();
    expect(done.body.data.activated).toBe(false);
    expect(await subscription(w.subscriptionId)).toMatchObject({ status: 'ACTIVE', activationType: 'OVERRIDE' });
    expect(await activations(w.subscriptionId)).toBe(1);
  });

  it('rejection needs a note, keeps the subscription pending, and allows a new request later', async () => {
    const w = await world();
    const { body } = await requestOverride(w.branchAdmin, w.subscriptionId);
    expect((await reject(w.superAdmin, body.data.id, {})).status).toBe(400);

    const res = await reject(w.superAdmin, body.data.id, { note: 'Wait for the installation' });
    expect(res.body.data).toMatchObject({ status: 'REJECTED', decisionNote: 'Wait for the installation', decidedBy: { id: w.superAdmin.id } });
    expect((await subscription(w.subscriptionId)).status).toBe('PENDING');
    expect((await requestOverride(w.branchAdmin, w.subscriptionId)).status).toBe(201);
  });

  it('enforces four-eyes: nobody decides on their own request', async () => {
    const w = await world();
    const { body } = await requestOverride(w.superAdmin, w.subscriptionId);
    const own = await approve(w.superAdmin, body.data.id);
    expect(own.status).toBe(403);
    expect(own.body.error.message).toMatch(/raised yourself/);
    expect((await reject(w.superAdmin, body.data.id, { note: 'Not justified' })).status).toBe(403);
    expect((await approve(w.otherSuperAdmin, body.data.id)).status).toBe(200);
  });

  it('only a Super Admin decides', async () => {
    const w = await world();
    const { body } = await requestOverride(w.branchAdmin, w.subscriptionId);
    const anotherBranchAdmin = await createUser(Role.BRANCH_ADMIN, { branchId: w.branch.id });
    expect((await approve(anotherBranchAdmin, body.data.id)).status).toBe(403);
    expect((await reject(anotherBranchAdmin, body.data.id, { note: 'Not justified' })).status).toBe(403);
    expect((await approve(w.engineer, body.data.id)).status).toBe(403);
    expect((await approve(w.customerUser, body.data.id)).status).toBe(403);
    expect((await subscription(w.subscriptionId)).status).toBe('PENDING');
  });

  it('refuses to decide twice, after cancellation, or once the subscription activated by itself', async () => {
    const w = await world();
    const first = await requestOverride(w.branchAdmin, w.subscriptionId);
    await reject(w.superAdmin, first.body.data.id, { note: 'Not justified' });
    expect((await approve(w.superAdmin, first.body.data.id)).body.error.message).toMatch(/already rejected/);

    // Activated automatically while the request was waiting.
    const second = await requestOverride(w.branchAdmin, w.subscriptionId);
    const deliverPayment = await pendingPayment(w);
    const complete = await jobInProgress(w);
    await deliverPayment();
    await complete();
    const late = await approve(w.superAdmin, second.body.data.id);
    expect(late.status).toBe(409);
    expect(late.body.error.details).toEqual({ subscriptionStatus: 'ACTIVE' });
    expect(await subscription(w.subscriptionId)).toMatchObject({ activationType: 'AUTOMATIC', overrideRequestId: null });
    expect((await reject(w.superAdmin, second.body.data.id, { note: 'Activated automatically' })).status).toBe(200);

    // Cancellation closes pending requests.
    const b = await world();
    const req = await requestOverride(b.branchAdmin, b.subscriptionId);
    await request(app).post(`/api/v1/subscriptions/${b.subscriptionId}/cancel`).set(auth(b.customerUser)).send({ reason: 'Moved away' });
    expect((await approve(b.superAdmin, req.body.data.id)).status).toBe(409);
  });
});

describe('Activation races (each scenario repeated to shake out timing)', () => {
  const ROUNDS = 5;

  it('payment webhook and installation completion at the same moment activate exactly once', async () => {
    for (let i = 0; i < ROUNDS; i++) {
      await resetDatabase();
      const w = await world();
      const deliverPayment = await pendingPayment(w);
      const complete = await jobInProgress(w);

      const [paid, done] = await Promise.all([deliverPayment(), complete()]);
      expect(paid.status).toBe(200);
      expect(done.status).toBe(201);
      expect(await subscription(w.subscriptionId)).toMatchObject({ status: 'ACTIVE', activationType: 'AUTOMATIC' });
      expect(await activations(w.subscriptionId)).toBe(1);
      // Whichever finished second did the activation; the other did not.
      const byWebhook = paid.body.data.result === 'processed' && /activated/.test((await prisma.paymentEvent.findFirstOrThrow()).resultNote ?? '');
      expect([byWebhook, done.body.data.activated as boolean].filter(Boolean)).toHaveLength(1);
    }
  });

  it('deterministic version: both transactions forced to the activation check at the same time', async () => {
    // Barrier inside tryActivate: each caller waits until the other also arrives
    // (or 750 ms pass). With correct locking the second transaction cannot even
    // reach this point while the first holds the subscription lock, so only one
    // arrives at a time. Without the lock both meet here and each sees the
    // other's work as uncommitted: nobody would activate.
    const w = await world();
    const deliverPayment = await pendingPayment(w);
    const complete = await jobInProgress(w);
    const real = activation.tryActivate;
    let arrived = 0;
    let concurrentArrivals = 0;
    let release!: () => void;
    const bothHere = new Promise<void>((resolve) => (release = resolve));
    const spy = jest.spyOn(activation, 'tryActivate').mockImplementation(async (...args) => {
      arrived += 1;
      if (arrived === 2) {
        concurrentArrivals += 1;
        release();
      }
      await Promise.race([bothHere, new Promise((r) => setTimeout(r, 750))]);
      arrived -= 1;
      return real(...args);
    });

    try {
      const [paid, done] = await Promise.all([deliverPayment(), complete()]);
      expect([paid.status, done.status]).toEqual([200, 201]);
    } finally {
      spy.mockRestore();
    }
    expect(concurrentArrivals).toBe(0); // the lock serialised them
    expect(await subscription(w.subscriptionId)).toMatchObject({ status: 'ACTIVE' });
    expect(await activations(w.subscriptionId)).toBe(1);
  });

  it('override approval racing automatic activation: exactly one activation wins', async () => {
    for (let i = 0; i < ROUNDS; i++) {
      await resetDatabase();
      const w = await world();
      const deliverPayment = await pendingPayment(w);
      await deliverPayment(); // paid; only installation missing
      const complete = await jobInProgress(w);
      const { body } = await requestOverride(w.branchAdmin, w.subscriptionId);

      const [approved, done] = await Promise.all([approve(w.superAdmin, body.data.id), complete()]);
      const sub = await subscription(w.subscriptionId);
      expect(sub.status).toBe('ACTIVE');
      expect(await activations(w.subscriptionId)).toBe(1);
      if (sub.activationType === 'OVERRIDE') {
        expect([approved.status, done.body.data.activated]).toEqual([200, false]);
      } else {
        expect([approved.status, done.body.data.activated]).toEqual([409, true]);
        expect((await prisma.activationOverrideRequest.findUniqueOrThrow({ where: { id: body.data.id } })).status).toBe('PENDING');
      }
    }
  });

  it('override approval racing customer cancellation: never both', async () => {
    for (let i = 0; i < ROUNDS; i++) {
      await resetDatabase();
      const w = await world();
      const { body } = await requestOverride(w.branchAdmin, w.subscriptionId);

      const [approved, cancelled] = await Promise.all([
        approve(w.superAdmin, body.data.id),
        request(app).post(`/api/v1/subscriptions/${w.subscriptionId}/cancel`).set(auth(w.customerUser)).send({ reason: 'Changed my mind' }),
      ]);
      const sub = await subscription(w.subscriptionId);
      const req = await prisma.activationOverrideRequest.findUniqueOrThrow({ where: { id: body.data.id } });
      if (sub.status === 'ACTIVE') {
        expect([approved.status, cancelled.status, req.status]).toEqual([200, 403, 'APPROVED']); // customers cannot cancel active
      } else {
        expect(sub.status).toBe('CANCELLED');
        expect([approved.status, cancelled.status, req.status]).toEqual([409, 200, 'REJECTED']);
      }
    }
  });
});

import request from 'supertest';
import { Role } from '@prisma/client';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import {
  createAddress,
  createBranch,
  createCustomer,
  createCustomerWithLogin,
  createPlan,
  createUser,
  resetDatabase,
  tokenFor,
} from '../helpers/db';

const app = createApp();
const auth = (user: { id: string; role: Role }) => ({ Authorization: `Bearer ${tokenFor(user)}` });

const inDays = (n: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

beforeEach(resetDatabase);

/** A logged-in customer with one address, plus a purchasable plan. */
async function customerSetup() {
  const branch = await createBranch();
  const { user, customer } = await createCustomerWithLogin(branch.id);
  const address = await createAddress(customer.id);
  const plan = await createPlan();
  return { branch, user, customer, address, plan };
}

const buy = (user: { id: string; role: Role }, body: Record<string, unknown>) =>
  request(app).post('/api/v1/subscriptions').set(auth(user)).send(body);

/** Moves a purchased subscription to ACTIVE with a paid invoice (as payment + installation would). */
async function makeActiveAndPaid(subscriptionId: string, endDate = new Date(Date.now() + 365 * 86400_000)) {
  const invoice = await prisma.invoice.findUniqueOrThrow({ where: { subscriptionId } });
  const payment = await prisma.payment.create({
    data: {
      invoiceId: invoice.id, provider: 'mock', providerPaymentId: `pay_${subscriptionId}`, idempotencyKey: 'k1',
      status: 'SUCCEEDED', amountMinor: invoice.amountMinor, currency: invoice.currency, succeededAt: new Date(),
    },
  });
  await prisma.invoice.update({ where: { id: invoice.id }, data: { status: 'PAID', paidAt: new Date(), paidByPaymentId: payment.id } });
  const { customer } = await prisma.subscription.findUniqueOrThrow({ where: { id: subscriptionId }, select: { customer: true } });
  const engineer = await createUser(Role.FIELD_ENGINEER, { branchId: customer.branchId });
  await prisma.installationJob.updateMany({
    where: { subscriptionId },
    data: { status: 'COMPLETED', assignedEngineerId: engineer.id, completedAt: new Date(), version: 4 },
  });
  const startDate = new Date(endDate.getTime() - 365 * 86400_000); // 12-month term ending at endDate
  await prisma.subscription.update({
    where: { id: subscriptionId },
    data: { status: 'ACTIVE', activationType: 'AUTOMATIC', activatedAt: startDate, startDate, endDate },
  });
  return payment;
}

describe('POST /subscriptions (purchase)', () => {
  it('creates subscription + snapshot + invoice + installation job in one go', async () => {
    const { user, customer, address, plan } = await customerSetup();
    const res = await buy(user, { addressId: address.id, planId: plan.id, preferredInstallDate: inDays(3) });

    expect(res.status).toBe(201);
    const s = res.body.data;
    expect(s).toMatchObject({
      customerId: customer.id,
      addressId: address.id,
      status: 'PENDING',
      planNameSnapshot: plan.name,
      priceMinorSnapshot: 600000,
      currencySnapshot: 'INR',
      durationMonthsSnapshot: 12,
      termsSnapshot: plan.terms,
      activatedAt: null,
      invoice: { amountMinor: 600000, currency: 'INR', status: 'OPEN' },
    });
    expect(s.installationJobs).toHaveLength(1);
    expect(s.installationJobs[0]).toMatchObject({ attemptNumber: 1, status: 'PENDING', version: 1 });
    expect(s.installationJobs[0].preferredDate.slice(0, 10)).toBe(inDays(3));

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'subscription.purchased', entityId: s.id } });
    expect(audit).toMatchObject({ actorId: user.id, branchId: customer.branchId });
  });

  it('keeps the purchased price after the plan price changes later', async () => {
    const { user, address, plan } = await customerSetup();
    const res = await buy(user, { addressId: address.id, planId: plan.id });
    await prisma.plan.update({ where: { id: plan.id }, data: { priceMinor: 999900, name: 'Renamed plan' } });

    const after = await request(app).get(`/api/v1/subscriptions/${res.body.data.id}`).set(auth(user));
    expect(after.body.data).toMatchObject({ priceMinorSnapshot: 600000, planNameSnapshot: plan.name, invoice: { amountMinor: 600000 } });
  });

  it('lets one customer hold multiple subscriptions: other services, other addresses', async () => {
    const { user, customer, address, plan } = await customerSetup();
    const secondAddress = await createAddress(customer.id);
    const otherService = await createPlan();

    await buy(user, { addressId: address.id, planId: plan.id }).expect(201);
    await buy(user, { addressId: address.id, planId: otherService.id }).expect(201); // different service, same address
    await buy(user, { addressId: secondAddress.id, planId: plan.id }).expect(201); // same service, different address

    const list = await request(app).get('/api/v1/subscriptions').set(auth(user));
    expect(list.body.meta.total).toBe(3);
  });

  it('rejects a second live subscription for the same service at the same address (409)', async () => {
    const { user, address, plan } = await customerSetup();
    await buy(user, { addressId: address.id, planId: plan.id }).expect(201);
    const sameServiceOtherPlan = await createPlan({ serviceId: plan.serviceId });
    const res = await buy(user, { addressId: address.id, planId: sameServiceOtherPlan.id });
    expect(res.status).toBe(409);
  });

  it('handles a double-clicked "Buy": exactly one subscription, invoice and job are created', async () => {
    const { user, address, plan } = await customerSetup();
    const results = await Promise.all([
      buy(user, { addressId: address.id, planId: plan.id }),
      buy(user, { addressId: address.id, planId: plan.id }),
      buy(user, { addressId: address.id, planId: plan.id }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    // The failed attempts rolled back completely: no orphan invoice or job.
    expect(await prisma.subscription.count()).toBe(1);
    expect(await prisma.invoice.count()).toBe(1);
    expect(await prisma.installationJob.count()).toBe(1);
  });

  it('blocks buying with someone else\'s address or for someone else (404)', async () => {
    const { user, branch, plan } = await customerSetup();
    const other = await createCustomerWithLogin(branch.id);
    const otherAddress = await createAddress(other.customer.id);

    expect((await buy(user, { addressId: otherAddress.id, planId: plan.id })).status).toBe(404);
    expect((await buy(user, { customerId: other.customer.id, addressId: otherAddress.id, planId: plan.id })).status).toBe(404);
    expect(await prisma.subscription.count()).toBe(0);
  });

  it('lets office staff buy for customers in scope only', async () => {
    const ba = await createUser(Role.BRANCH_ADMIN);
    const mine = await createCustomer(ba.branchId!);
    const mineAddress = await createAddress(mine.id);
    const foreign = await createCustomer((await createBranch()).id);
    const foreignAddress = await createAddress(foreign.id);
    const plan = await createPlan();

    const ok = await buy(ba, { customerId: mine.id, addressId: mineAddress.id, planId: plan.id });
    expect(ok.status).toBe(201);
    expect(ok.body.data.createdById).toBe(ba.id);
    expect((await buy(ba, { customerId: foreign.id, addressId: foreignAddress.id, planId: plan.id })).status).toBe(404);
    expect((await buy(ba, { addressId: mineAddress.id, planId: plan.id })).status).toBe(400); // customerId required
  });

  it.each([
    ['inactive plan', async (p: { id: string }) => prisma.plan.update({ where: { id: p.id }, data: { isActive: false } })],
    ['inactive service', async (p: { serviceId: string }) => prisma.service.update({ where: { id: p.serviceId }, data: { isActive: false } })],
  ])('refuses to sell an %s (422)', async (_label, retire) => {
    const { user, address, plan } = await customerSetup();
    await retire(plan);
    expect((await buy(user, { addressId: address.id, planId: plan.id })).status).toBe(422);
  });

  it('refuses archived addresses, inactive branches and free plans (422)', async () => {
    const { user, branch, address, plan } = await customerSetup();
    const free = await createPlan({ priceMinor: 0 });
    expect((await buy(user, { addressId: address.id, planId: free.id })).status).toBe(422);

    await prisma.address.update({ where: { id: address.id }, data: { archivedAt: new Date() } });
    expect((await buy(user, { addressId: address.id, planId: plan.id })).status).toBe(422);

    await prisma.address.update({ where: { id: address.id }, data: { archivedAt: null } });
    await prisma.branch.update({ where: { id: branch.id }, data: { isActive: false } });
    expect((await buy(user, { addressId: address.id, planId: plan.id })).status).toBe(422);
  });

  it.each([
    ['a past install date', { preferredInstallDate: inDays(-1) }],
    ['an install date too far ahead', { preferredInstallDate: inDays(120) }],
    ['a malformed date', { preferredInstallDate: '04/12/2026' }],
    ['a missing plan', { planId: undefined }],
  ])('validates input: %s (400)', async (_label, override) => {
    const { user, address, plan } = await customerSetup();
    expect((await buy(user, { addressId: address.id, planId: plan.id, ...override })).status).toBe(400);
  });

  it('is forbidden for field engineers', async () => {
    const eng = await createUser(Role.FIELD_ENGINEER);
    expect((await buy(eng, { addressId: '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e', planId: '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e' })).status).toBe(403);
  });
});

describe('GET /subscriptions (scoping)', () => {
  it('shows customers their own subscriptions and branch admins their branch', async () => {
    const a = await customerSetup();
    const sub = await buy(a.user, { addressId: a.address.id, planId: a.plan.id });
    const b = await customerSetup(); // different branch
    await buy(b.user, { addressId: b.address.id, planId: b.plan.id });

    const own = await request(app).get('/api/v1/subscriptions').set(auth(a.user));
    expect(own.body.data.map((s: { id: string }) => s.id)).toEqual([sub.body.data.id]);
    expect((await request(app).get(`/api/v1/subscriptions/${sub.body.data.id}`).set(auth(b.user))).status).toBe(404);

    const ba = await createUser(Role.BRANCH_ADMIN, { branchId: a.branch.id });
    const branchList = await request(app).get('/api/v1/subscriptions?status=PENDING').set(auth(ba));
    expect(branchList.body.data.map((s: { id: string }) => s.id)).toEqual([sub.body.data.id]);

    const sa = await createUser(Role.SUPER_ADMIN);
    expect((await request(app).get('/api/v1/subscriptions').set(auth(sa))).body.meta.total).toBe(2);
  });
});

describe('POST /subscriptions/:id/cancel', () => {
  it('cancels a pending subscription: invoice voided, open job cancelled with a new version', async () => {
    const { user, address, plan } = await customerSetup();
    const sub = (await buy(user, { addressId: address.id, planId: plan.id })).body.data;

    const res = await request(app).post(`/api/v1/subscriptions/${sub.id}/cancel`).set(auth(user)).send({ reason: 'Changed my mind' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'CANCELLED', cancellationReason: 'Changed my mind', invoice: { status: 'VOID' } });
    expect(res.body.data.installationJobs[0]).toMatchObject({ status: 'CANCELLED', version: 2 });

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'subscription.cancelled', entityId: sub.id } });
    expect(audit.metadata).toMatchObject({ previousStatus: 'PENDING', invoice: 'voided', installationJobsCancelled: 1 });

    // The address + service is free again.
    await buy(user, { addressId: address.id, planId: plan.id }).expect(201);
  });

  it('lets the office cancel an active paid subscription and flags the payment for refund', async () => {
    const ba = await createUser(Role.BRANCH_ADMIN);
    const customer = await createCustomer(ba.branchId!);
    const address = await createAddress(customer.id);
    const plan = await createPlan();
    const sub = (await buy(ba, { customerId: customer.id, addressId: address.id, planId: plan.id })).body.data;
    const payment = await makeActiveAndPaid(sub.id);

    const res = await request(app).post(`/api/v1/subscriptions/${sub.id}/cancel`).set(auth(ba)).send({ reason: 'Customer relocated abroad' });
    expect(res.status).toBe(200);
    expect(res.body.data.invoice.status).toBe('PAID'); // money was received; invoice stays paid
    const flagged = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(flagged).toMatchObject({ refundRequired: true, refundReason: 'Subscription cancelled after payment' });
  });

  it('does not let customers cancel an active subscription themselves (403)', async () => {
    const { user, address, plan } = await customerSetup();
    const sub = (await buy(user, { addressId: address.id, planId: plan.id })).body.data;
    await makeActiveAndPaid(sub.id);
    const res = await request(app).post(`/api/v1/subscriptions/${sub.id}/cancel`).set(auth(user)).send({ reason: 'Too expensive' });
    expect(res.status).toBe(403);
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } })).status).toBe('ACTIVE');
  });

  it('rejects cancelling twice (409), without a reason (400), or someone else\'s (404)', async () => {
    const { user, branch, address, plan } = await customerSetup();
    const sub = (await buy(user, { addressId: address.id, planId: plan.id })).body.data;
    const url = `/api/v1/subscriptions/${sub.id}/cancel`;

    expect((await request(app).post(url).set(auth(user)).send({})).status).toBe(400);
    const stranger = await createCustomerWithLogin(branch.id);
    expect((await request(app).post(url).set(auth(stranger.user)).send({ reason: 'Not mine' })).status).toBe(404);

    await request(app).post(url).set(auth(user)).send({ reason: 'First time' }).expect(200);
    expect((await request(app).post(url).set(auth(user)).send({ reason: 'Second time' })).status).toBe(409);
    expect(await prisma.auditLog.count({ where: { action: 'subscription.cancelled' } })).toBe(1);
  });

  it('closes pending activation override requests', async () => {
    const ba = await createUser(Role.BRANCH_ADMIN);
    const customer = await createCustomer(ba.branchId!);
    const address = await createAddress(customer.id);
    const plan = await createPlan();
    const sub = (await buy(ba, { customerId: customer.id, addressId: address.id, planId: plan.id })).body.data;
    await prisma.activationOverrideRequest.create({ data: { subscriptionId: sub.id, reason: 'Hospital, pays by cheque', requestedById: ba.id } });

    await request(app).post(`/api/v1/subscriptions/${sub.id}/cancel`).set(auth(ba)).send({ reason: 'Duplicate order' }).expect(200);
    const req = await prisma.activationOverrideRequest.findFirstOrThrow({ where: { subscriptionId: sub.id } });
    expect(req).toMatchObject({ status: 'REJECTED', decidedById: ba.id, decisionNote: 'Subscription cancelled' });
  });
});

describe('POST /subscriptions/expire-due', () => {
  it('expires active subscriptions past their end date only', async () => {
    const sa = await createUser(Role.SUPER_ADMIN);
    const a = await customerSetup();
    const due = (await buy(a.user, { addressId: a.address.id, planId: a.plan.id })).body.data;
    const b = await customerSetup();
    const notDue = (await buy(b.user, { addressId: b.address.id, planId: b.plan.id })).body.data;
    await makeActiveAndPaid(due.id, new Date(Date.now() - 1000 * 60));
    await makeActiveAndPaid(notDue.id);

    const res = await request(app).post('/api/v1/subscriptions/expire-due').set(auth(sa));
    expect(res.body.data).toEqual({ expired: 1 });
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: due.id } })).status).toBe('EXPIRED');
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: notDue.id } })).status).toBe('ACTIVE');

    // Idempotent: running again expires nothing more.
    expect((await request(app).post('/api/v1/subscriptions/expire-due').set(auth(sa))).body.data).toEqual({ expired: 0 });
  });

  it('is restricted to the super admin', async () => {
    const ba = await createUser(Role.BRANCH_ADMIN);
    expect((await request(app).post('/api/v1/subscriptions/expire-due').set(auth(ba))).status).toBe(403);
  });
});

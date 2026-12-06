import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { Prisma, Role } from '@prisma/client';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { paymentProvider } from '../../src/modules/billing/providers';
import type { MockPaymentProvider } from '../../src/modules/billing/providers/mock.provider';
import { loginRateLimiter } from '../../src/modules/auth/auth.routes';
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
const logs = (by: Actor, query = '') => request(app).get(`/api/v1/audit-logs${query}`).set(auth(by));

beforeEach(async () => {
  await resetDatabase();
  loginRateLimiter.reset();
});

/** A branch where a customer purchased a plan through the API (audited in that branch). */
async function branchWithPurchase() {
  const branch = await createBranch();
  const admin = await createUser(Role.BRANCH_ADMIN, { branchId: branch.id });
  const { user: customerUser, customer } = await createCustomerWithLogin(branch.id);
  const address = await createAddress(customer.id);
  const plan = await createPlan();
  const sub = await request(app).post('/api/v1/subscriptions').set(auth(customerUser)).send({ addressId: address.id, planId: plan.id });
  expect(sub.status).toBe(201);
  return { branch, admin, customerUser, subscriptionId: sub.body.data.id as string, purchaseRequestId: sub.headers['x-request-id'] as string };
}

describe('GET /audit-logs: scope', () => {
  it('Super Admin sees everything (incl. platform-wide entries); a Branch Admin only their branch', async () => {
    const superAdmin = await createUser(Role.SUPER_ADMIN);
    const a = await branchWithPurchase();
    const b = await branchWithPurchase();
    const service = await request(app).post('/api/v1/services').set(auth(superAdmin)).send({ code: 'FIBRE', name: 'Fibre broadband' });
    expect(service.status).toBe(201);

    const all = await logs(superAdmin);
    expect(all.status).toBe(200);
    expect(all.body.data.map((l: { action: string }) => l.action)).toEqual(
      expect.arrayContaining(['subscription.purchased', 'service.created']),
    );
    expect(all.body.meta.total).toBe(3);

    const own = await logs(a.admin);
    expect(own.body.data).toHaveLength(1);
    expect(own.body.data[0]).toMatchObject({
      action: 'subscription.purchased', entityType: 'subscription', entityId: a.subscriptionId, branchId: a.branch.id,
      actor: { id: a.customerUser.id, role: 'CUSTOMER' },
    });
    expect(typeof own.body.data[0].id).toBe('string'); // BigInt sent as a string
    expect((await logs(a.admin, `?branchId=${b.branch.id}`)).body.data).toEqual([]); // filters never widen scope
  });

  it('is for office admins only and has no way to change entries', async () => {
    const a = await branchWithPurchase();
    const engineer = await createUser(Role.FIELD_ENGINEER, { branchId: a.branch.id });
    expect((await logs(engineer)).status).toBe(403);
    expect((await logs(a.customerUser)).status).toBe(403);
    expect((await request(app).get('/api/v1/audit-logs')).status).toBe(401);

    const superAdmin = await createUser(Role.SUPER_ADMIN);
    const [entry] = (await logs(superAdmin)).body.data;
    expect((await request(app).delete(`/api/v1/audit-logs/${entry.id}`).set(auth(superAdmin))).status).toBe(404);
    expect((await request(app).patch(`/api/v1/audit-logs/${entry.id}`).set(auth(superAdmin)).send({ action: 'x' })).status).toBe(404);
  });
});

describe('GET /audit-logs: filters', () => {
  it('shows the full history of one entity, newest first, and filters by action, prefix, actor and request', async () => {
    const superAdmin = await createUser(Role.SUPER_ADMIN);
    const a = await branchWithPurchase();
    const cancel = await request(app).post(`/api/v1/subscriptions/${a.subscriptionId}/cancel`).set(auth(a.admin)).send({ reason: 'Customer moved' });
    expect(cancel.status).toBe(200);

    const history = await logs(superAdmin, `?entityType=subscription&entityId=${a.subscriptionId}`);
    expect(history.body.data.map((l: { action: string }) => l.action)).toEqual(['subscription.cancelled', 'subscription.purchased']);

    const actions = async (q: string) => (await logs(superAdmin, q)).body.data.map((l: { action: string }) => l.action);
    expect(await actions('?action=subscription.cancelled')).toEqual(['subscription.cancelled']);
    expect(await actions('?action=subscription.')).toEqual(['subscription.cancelled', 'subscription.purchased']);
    expect(await actions('?action=subscription')).toEqual([]); // exact match unless it ends with "."
    expect(await actions(`?actorId=${a.admin.id}`)).toEqual(['subscription.cancelled']);
    // Trace one HTTP request end to end via its X-Request-Id.
    expect(await actions(`?requestId=${a.purchaseRequestId}`)).toEqual(['subscription.purchased']);
  });

  it('separates system actions (payment provider) from user actions', async () => {
    const superAdmin = await createUser(Role.SUPER_ADMIN);
    const a = await branchWithPurchase();
    const invoice = await prisma.invoice.findUniqueOrThrow({ where: { subscriptionId: a.subscriptionId } });
    const checkout = await request(app).post(`/api/v1/invoices/${invoice.id}/payments`).set(auth(a.customerUser)).set('Idempotency-Key', randomUUID()).send();
    const body = JSON.stringify({ id: `evt_${randomUUID()}`, type: 'payment.succeeded', data: { paymentId: checkout.body.data.payment.providerPaymentId, amountMinor: invoice.amountMinor, currency: 'INR' } });
    await request(app).post('/api/v1/webhooks/payments').set('Content-Type', 'application/json').set((paymentProvider as MockPaymentProvider).signWebhook(body)).send(body);

    const system = await logs(superAdmin, '?systemOnly=true');
    expect(system.body.data.map((l: { action: string; actor: unknown }) => [l.action, l.actor])).toEqual([['payment.succeeded', null]]);
    expect((await logs(superAdmin, '?systemOnly=false')).body.data.map((l: { action: string }) => l.action))
      .toEqual(['payment.initiated', 'subscription.purchased']);
  });

  it('filters by time range: from is inclusive, to is exclusive; a plain date means start of day (UTC)', async () => {
    const superAdmin = await createUser(Role.SUPER_ADMIN);
    for (const [action, at] of [['test.one', '2026-11-01T10:00:00Z'], ['test.two', '2026-11-02T10:00:00Z'], ['test.three', '2026-11-03T00:00:00Z']]) {
      await prisma.auditLog.create({ data: { action: action!, entityType: 'test', entityId: action!, createdAt: new Date(at!) } });
    }
    const actions = async (q: string) => (await logs(superAdmin, q)).body.data.map((l: { action: string }) => l.action);
    expect(await actions('?from=2026-11-02&to=2026-11-03')).toEqual(['test.two']);
    expect(await actions('?from=2026-11-02T10:00:00Z')).toEqual(['test.three', 'test.two']);
    expect(await actions('?to=2026-11-02T10:00:00%2B00:00')).toEqual(['test.one']);
  });

  it('rejects invalid filters with 400', async () => {
    const superAdmin = await createUser(Role.SUPER_ADMIN);
    for (const q of ['?entityId=abc', '?action=DROP TABLE', '?from=2026-11-03&to=2026-11-02', '?from=yesterday', '?actorId=1', '?pageSize=1000']) {
      expect({ q, status: (await logs(superAdmin, q)).status }).toEqual({ q, status: 400 });
    }
  });
});

describe('Audit log integrity', () => {
  it('is append-only in the database itself: UPDATE and DELETE are rejected, even through the ORM', async () => {
    const entry = await prisma.auditLog.create({ data: { action: 'test.created', entityType: 'test', entityId: '1' } });

    await expect(prisma.auditLog.update({ where: { id: entry.id }, data: { action: 'test.tampered' } })).rejects.toThrow(/append-only/);
    await expect(prisma.auditLog.deleteMany({})).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRaw`UPDATE audit_logs SET metadata = '{}'::jsonb`).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRaw(Prisma.sql`DELETE FROM audit_logs WHERE id = ${entry.id}`)).rejects.toThrow(/append-only/);
    expect(await prisma.auditLog.findUniqueOrThrow({ where: { id: entry.id } })).toMatchObject({ action: 'test.created' });
  });

  it('never contains passwords, hashes, tokens or webhook signatures', async () => {
    const branch = await createBranch();
    const email = `audit-${randomUUID()}@example.com`;
    const password = 'Very-Secret-Passw0rd!';
    const newPassword = 'Even-More-Secret-Passw0rd!';

    const registered = await request(app).post('/api/v1/auth/register').send({ email, password, fullName: 'Audit Tester', branchId: branch.id });
    expect(registered.status).toBe(201);
    const login = await request(app).post('/api/v1/auth/login').send({ email, password });
    const token = login.body.data.accessToken as string;
    expect(token).toEqual(expect.any(String));
    const changed = await request(app).post('/api/v1/auth/change-password').set('Authorization', `Bearer ${token}`).send({ currentPassword: password, newPassword });
    expect(changed.status).toBeLessThan(300);

    // Payment flow incl. a signed webhook.
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    const customer = await prisma.customer.findUniqueOrThrow({ where: { userId: user.id } });
    const address = await createAddress(customer.id);
    const plan = await createPlan();
    const sub = await request(app).post('/api/v1/subscriptions').set(auth(user)).send({ addressId: address.id, planId: plan.id });
    const checkout = await request(app).post(`/api/v1/invoices/${sub.body.data.invoice.id}/payments`).set(auth(user)).set('Idempotency-Key', randomUUID()).send();
    const body = JSON.stringify({ id: `evt_${randomUUID()}`, type: 'payment.succeeded', data: { paymentId: checkout.body.data.payment.providerPaymentId, amountMinor: plan.priceMinor, currency: 'INR' } });
    const signed = (paymentProvider as MockPaymentProvider).signWebhook(body);
    expect((await request(app).post('/api/v1/webhooks/payments').set('Content-Type', 'application/json').set(signed).send(body)).status).toBe(200);

    const everything = JSON.stringify(await prisma.auditLog.findMany(), (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
    const actions = (await prisma.auditLog.findMany({ select: { action: true } })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['customer.registered', 'user.password_changed', 'payment.initiated', 'payment.succeeded']));
    const hash = (await prisma.user.findUniqueOrThrow({ where: { email } })).passwordHash;
    for (const secret of [password, newPassword, hash, token, signed['x-webhook-signature']!, process.env.PAYMENT_WEBHOOK_SECRET!, process.env.JWT_SECRET!]) {
      expect(everything).not.toContain(secret);
    }
    expect(everything).not.toMatch(/password_?hash|"password"|accessToken/i);
  });
});

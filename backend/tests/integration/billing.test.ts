import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { Role } from '@prisma/client';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { paymentProvider } from '../../src/modules/billing/providers';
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

beforeEach(resetDatabase);

/** A customer who has purchased one plan: returns the user and the open invoice. */
async function purchased() {
  const branch = await createBranch();
  const { user, customer } = await createCustomerWithLogin(branch.id);
  const address = await createAddress(customer.id);
  const plan = await createPlan({ priceMinor: 600000 });
  const sub = await request(app).post('/api/v1/subscriptions').set(auth(user)).send({ addressId: address.id, planId: plan.id });
  return { branch, user, customer, subscription: sub.body.data, invoiceId: sub.body.data.invoice.id as string };
}

const pay = (user: { id: string; role: Role }, invoiceId: string, key?: string, body: object = {}) => {
  const req = request(app).post(`/api/v1/invoices/${invoiceId}/payments`).set(auth(user));
  if (key !== undefined) req.set('Idempotency-Key', key);
  return req.send(body);
};

describe('POST /invoices/:id/payments (checkout)', () => {
  it('creates a PENDING payment for the invoice amount through the provider', async () => {
    const { user, invoiceId } = await purchased();
    const key = randomUUID();
    const res = await pay(user, invoiceId, key);

    expect(res.status).toBe(201);
    expect(res.body.data.payment).toMatchObject({
      invoiceId, provider: 'mock', status: 'PENDING', amountMinor: 600000, currency: 'INR', refundRequired: false,
    });
    expect(res.body.data.payment.providerPaymentId).toMatch(/^mock_pay_/);
    expect(res.body.data.checkoutUrl).toContain(res.body.data.payment.providerPaymentId);
    expect(await prisma.auditLog.count({ where: { action: 'payment.initiated', entityId: res.body.data.payment.id } })).toBe(1);
  });

  it('ignores any amount sent by the client', async () => {
    const { user, invoiceId } = await purchased();
    const res = await pay(user, invoiceId, randomUUID(), { amountMinor: 1, currency: 'USD' });
    expect(res.body.data.payment).toMatchObject({ amountMinor: 600000, currency: 'INR' });
  });

  it('replays the same payment for a repeated Idempotency-Key (no second payment, no second provider call)', async () => {
    const { user, invoiceId } = await purchased();
    const key = randomUUID();
    const first = await pay(user, invoiceId, key);
    const spy = jest.spyOn(paymentProvider, 'createPayment');

    const second = await pay(user, invoiceId, key);
    expect(second.status).toBe(200);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body.data.payment.id).toBe(first.body.data.payment.id);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    expect(await prisma.payment.count()).toBe(1);
  });

  it('creates exactly one payment when the same key is sent concurrently', async () => {
    const { user, invoiceId } = await purchased();
    const key = randomUUID();
    const results = await Promise.all([1, 2, 3, 4].map(() => pay(user, invoiceId, key)));

    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 200)).toHaveLength(3);
    expect(new Set(results.map((r) => r.body.data.payment.id)).size).toBe(1);
    expect(await prisma.payment.count()).toBe(1);
  });

  it('recovers from a true race: both requests pass the replay check, only one insert wins', async () => {
    const { user, invoiceId } = await purchased();
    const key = randomUUID();
    // Barrier: hold every provider call until two have arrived, so neither request
    // has inserted yet when the other passes the "key already used?" check.
    const original = paymentProvider.createPayment.bind(paymentProvider);
    let arrived = 0;
    let release!: () => void;
    const bothArrived = new Promise<void>((r) => (release = r));
    const spy = jest.spyOn(paymentProvider, 'createPayment').mockImplementation(async (req) => {
      if (++arrived === 2) release();
      await bothArrived;
      return original(req);
    });

    const [a, b] = await Promise.all([pay(user, invoiceId, key), pay(user, invoiceId, key)]);
    spy.mockRestore();

    expect(arrived).toBe(2); // both really reached the provider
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.data.payment.id).toBe(b.body.data.payment.id);
    expect(await prisma.payment.count()).toBe(1);
  });

  it('allows a new attempt with a new key while the invoice is still open', async () => {
    const { user, invoiceId } = await purchased();
    await pay(user, invoiceId, randomUUID()).expect(201);
    await pay(user, invoiceId, randomUUID()).expect(201);
    const invoice = await request(app).get(`/api/v1/invoices/${invoiceId}`).set(auth(user));
    expect(invoice.body.data.payments).toHaveLength(2);
  });

  it.each([
    ['missing', undefined],
    ['too short', 'abc'],
    ['with illegal characters', 'key with spaces!'],
  ])('requires a valid Idempotency-Key header (%s -> 400)', async (_label, key) => {
    const { user, invoiceId } = await purchased();
    const res = await pay(user, invoiceId, key);
    expect(res.status).toBe(400);
    expect(res.body.error.details[0]).toMatchObject({ location: 'headers', path: 'Idempotency-Key' });
  });

  it('refuses to pay a void invoice (cancelled subscription) or a paid one (409)', async () => {
    const { user, subscription, invoiceId } = await purchased();
    await request(app).post(`/api/v1/subscriptions/${subscription.id}/cancel`).set(auth(user)).send({ reason: 'No longer needed' }).expect(200);
    const voidRes = await pay(user, invoiceId, randomUUID());
    expect(voidRes.status).toBe(409);
    expect(voidRes.body.error.message).toMatch(/void/);

    const other = await purchased();
    const p = await prisma.payment.create({
      data: { invoiceId: other.invoiceId, provider: 'mock', providerPaymentId: 'pay_x', idempotencyKey: 'paid-key-1', status: 'SUCCEEDED', amountMinor: 600000, currency: 'INR', succeededAt: new Date() },
    });
    await prisma.invoice.update({ where: { id: other.invoiceId }, data: { status: 'PAID', paidAt: new Date(), paidByPaymentId: p.id } });
    expect((await pay(other.user, other.invoiceId, randomUUID())).status).toBe(409);
  });

  it('returns 502 and stores nothing when the provider fails', async () => {
    const { user, invoiceId } = await purchased();
    const spy = jest.spyOn(paymentProvider, 'createPayment').mockRejectedValueOnce(new Error('ETIMEDOUT gateway.example'));
    const res = await pay(user, invoiceId, randomUUID());
    spy.mockRestore();
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('PAYMENT_PROVIDER_ERROR');
    expect(JSON.stringify(res.body)).not.toContain('ETIMEDOUT');
    expect(await prisma.payment.count()).toBe(0);
  });

  it('does not let a customer pay (or see) another customer\'s invoice, and blocks engineers', async () => {
    const { invoiceId } = await purchased();
    const stranger = await purchased();
    expect((await pay(stranger.user, invoiceId, randomUUID())).status).toBe(404);
    expect((await request(app).get(`/api/v1/invoices/${invoiceId}`).set(auth(stranger.user))).status).toBe(404);
    const eng = await createUser(Role.FIELD_ENGINEER);
    expect((await pay(eng, invoiceId, randomUUID())).status).toBe(403);
  });
});

describe('invoice and payment listing', () => {
  it('shows each customer only their invoices, with a display number', async () => {
    const a = await purchased();
    await purchased();
    const res = await request(app).get('/api/v1/invoices').set(auth(a.user));
    expect(res.body.meta.total).toBe(1);
    expect(res.body.data[0]).toMatchObject({ id: a.invoiceId, status: 'OPEN', displayNumber: expect.stringMatching(/^INV-\d{6}$/) });
  });

  it('scopes invoices for branch admins and filters by status', async () => {
    const ba = await createUser(Role.BRANCH_ADMIN);
    const customer = await createCustomer(ba.branchId!);
    const address = await createAddress(customer.id);
    const plan = await createPlan();
    const sub = await request(app).post('/api/v1/subscriptions').set(auth(ba)).send({ customerId: customer.id, addressId: address.id, planId: plan.id });
    await purchased(); // other branch

    const open = await request(app).get('/api/v1/invoices?status=OPEN').set(auth(ba));
    expect(open.body.data.map((i: { id: string }) => i.id)).toEqual([sub.body.data.invoice.id]);
    expect((await request(app).get('/api/v1/invoices?status=PAID').set(auth(ba))).body.data).toEqual([]);
  });

  it('gives the office a payments list with a refund-review filter; customers get 403 on the list', async () => {
    const a = await purchased();
    const payment = (await pay(a.user, a.invoiceId, randomUUID())).body.data.payment;
    await prisma.payment.update({ where: { id: payment.id }, data: { refundRequired: true, refundReason: 'test' } });
    const sa = await createUser(Role.SUPER_ADMIN);

    const queue = await request(app).get('/api/v1/payments?refundRequired=true').set(auth(sa));
    expect(queue.body.data.map((p: { id: string }) => p.id)).toEqual([payment.id]);
    expect((await request(app).get('/api/v1/payments').set(auth(a.user))).status).toBe(403);

    // Customers can still open their own payment by id, but not someone else's.
    expect((await request(app).get(`/api/v1/payments/${payment.id}`).set(auth(a.user))).status).toBe(200);
    const stranger = await purchased();
    expect((await request(app).get(`/api/v1/payments/${payment.id}`).set(auth(stranger.user))).status).toBe(404);
  });
});

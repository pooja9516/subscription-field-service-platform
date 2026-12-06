import request from 'supertest';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { Role } from '@prisma/client';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { addMonthsUtc } from '../../src/lib/dates';
import { paymentProvider } from '../../src/modules/billing/providers';
import { MockPaymentProvider } from '../../src/modules/billing/providers/mock.provider';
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
const auth = (user: { id: string; role: Role }) => ({ Authorization: `Bearer ${tokenFor(user)}` });
const nowSeconds = () => Math.floor(Date.now() / 1000);

beforeEach(resetDatabase);

type PaymentRow = { id: string; providerPaymentId: string; amountMinor: number };

/** Customer purchased a plan (₹6000) and started checkout: one PENDING payment. */
async function checkedOut() {
  const branch = await createBranch();
  const { user, customer } = await createCustomerWithLogin(branch.id);
  const address = await createAddress(customer.id);
  const plan = await createPlan({ priceMinor: 600000 });
  const sub = await request(app).post('/api/v1/subscriptions').set(auth(user)).send({ addressId: address.id, planId: plan.id });
  const subscriptionId = sub.body.data.id as string;
  const invoiceId = sub.body.data.invoice.id as string;
  const payment = await checkout(user, invoiceId);
  return { branch, user, customer, subscriptionId, invoiceId, payment };
}

async function checkout(user: { id: string; role: Role }, invoiceId: string, key = randomUUID()): Promise<PaymentRow> {
  const res = await request(app).post(`/api/v1/invoices/${invoiceId}/payments`).set(auth(user)).set('Idempotency-Key', key).send();
  expect(res.status).toBe(201);
  return res.body.data.payment;
}

const succeeded = (p: PaymentRow, data: object = {}) => ({
  id: `evt_${randomUUID()}`,
  type: 'payment.succeeded',
  data: { paymentId: p.providerPaymentId, amountMinor: p.amountMinor, currency: 'INR', ...data },
});
const failed = (p: PaymentRow, failureReason = 'Card declined') => ({
  id: `evt_${randomUUID()}`,
  type: 'payment.failed',
  data: { paymentId: p.providerPaymentId, failureReason },
});

/** Sends a webhook signed like the provider would (or with the given headers). */
function sendWebhook(event: object | string, opts: { headers?: Record<string, string>; timestamp?: number; target?: Server } = {}) {
  const body = typeof event === 'string' ? event : JSON.stringify(event);
  const headers = opts.headers ?? provider.signWebhook(body, opts.timestamp ?? nowSeconds());
  return request(opts.target ?? app).post('/api/v1/webhooks/payments').set('Content-Type', 'application/json').set(headers).send(body);
}

async function completeInstallation(subscriptionId: string, branchId: string) {
  const engineer = await createUser(Role.FIELD_ENGINEER, { branchId });
  await prisma.installationJob.updateMany({
    where: { subscriptionId },
    data: { status: 'COMPLETED', assignedEngineerId: engineer.id, completedAt: new Date(), version: 4 },
  });
}

const state = async (subscriptionId: string, paymentId: string) => ({
  subscription: await prisma.subscription.findUniqueOrThrow({ where: { id: subscriptionId } }),
  invoice: await prisma.invoice.findUniqueOrThrow({ where: { subscriptionId } }),
  payment: await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } }),
});

describe('POST /webhooks/payments: successful payment', () => {
  it('marks the payment SUCCEEDED and the invoice PAID; stays PENDING until installed', async () => {
    const { subscriptionId, payment } = await checkedOut();
    const event = succeeded(payment);
    const res = await sendWebhook(event);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ received: true, eventId: event.id, result: 'processed' });
    const s = await state(subscriptionId, payment.id);
    expect(s.payment).toMatchObject({ status: 'SUCCEEDED', reportedAmountMinor: 600000, reportedCurrency: 'INR', refundRequired: false });
    expect(s.payment.succeededAt).not.toBeNull();
    expect(s.invoice).toMatchObject({ status: 'PAID', paidByPaymentId: payment.id });
    expect(s.subscription.status).toBe('PENDING');

    const inbox = await prisma.paymentEvent.findMany();
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ providerEventId: event.id, paymentId: payment.id, result: 'PROCESSED', eventType: 'payment.succeeded' });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'payment.succeeded' } });
    expect(audit).toMatchObject({ actorId: null, entityId: payment.id });
  });

  it('activates the subscription when installation is already complete', async () => {
    const { branch, subscriptionId, payment } = await checkedOut();
    await completeInstallation(subscriptionId, branch.id);

    const res = await sendWebhook(succeeded(payment));
    expect(res.body.data.result).toBe('processed');
    const { subscription } = await state(subscriptionId, payment.id);
    expect(subscription).toMatchObject({ status: 'ACTIVE', activationType: 'AUTOMATIC' });
    expect(subscription.startDate).not.toBeNull();
    expect(subscription.endDate!.toISOString()).toBe(addMonthsUtc(subscription.startDate!, 12).toISOString());
    expect(await prisma.auditLog.count({ where: { action: 'subscription.activated', entityId: subscriptionId, actorId: null } })).toBe(1);
  });
});

describe('POST /webhooks/payments: duplicates and retries', () => {
  it('applies an event exactly once when the provider delivers it 5 times concurrently', async () => {
    const { branch, subscriptionId, payment } = await checkedOut();
    await completeInstallation(subscriptionId, branch.id);
    const body = JSON.stringify(succeeded(payment));

    const results = await Promise.all([1, 2, 3, 4, 5].map(() => sendWebhook(body)));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    const outcomes = results.map((r) => r.body.data.result).sort();
    expect(outcomes).toEqual(['duplicate', 'duplicate', 'duplicate', 'duplicate', 'processed']);

    expect(await prisma.paymentEvent.count()).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'payment.succeeded' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'subscription.activated' } })).toBe(1);
  });

  it('answers a later redelivery (fresh signature, same event id) with "duplicate" and changes nothing', async () => {
    const { subscriptionId, payment } = await checkedOut();
    const body = JSON.stringify(succeeded(payment));
    await sendWebhook(body);
    const before = await state(subscriptionId, payment.id);

    const again = await sendWebhook(body, { timestamp: nowSeconds() + 5 });
    expect(again.status).toBe(200);
    expect(again.body.data.result).toBe('duplicate');
    expect(await state(subscriptionId, payment.id)).toEqual(before);
  });

  it('returns 409 for a payment it does not know yet, then processes the provider retry', async () => {
    const { user, invoiceId } = await checkedOut();
    // The provider already knows this payment (same id derivation), our DB does not yet.
    const key = randomUUID();
    const upcoming = await provider.createPayment({ amountMinor: 600000, currency: 'INR', invoiceId, idempotencyKey: key, description: 'x' });
    const body = JSON.stringify({ id: `evt_${randomUUID()}`, type: 'payment.succeeded', data: { paymentId: upcoming.providerPaymentId, amountMinor: 600000, currency: 'INR' } });

    const early = await sendWebhook(body);
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('CONFLICT');
    expect(await prisma.paymentEvent.count()).toBe(0); // not stored: the retry must be processed

    await checkout(user, invoiceId, key); // our insert lands
    const retry = await sendWebhook(body);
    expect(retry.body.data.result).toBe('processed');
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).status).toBe('PAID');
  });

  it('rolls everything back on an unexpected error, so the retry succeeds cleanly', async () => {
    const { branch, subscriptionId, payment } = await checkedOut();
    await completeInstallation(subscriptionId, branch.id);
    const body = JSON.stringify(succeeded(payment));
    const spy = jest.spyOn(activation, 'tryActivate').mockRejectedValueOnce(new Error('simulated crash during activation'));

    const crashed = await sendWebhook(body);
    expect(crashed.status).toBe(500);
    expect(crashed.body.error.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(crashed.body)).not.toContain('simulated crash'); // internals not leaked
    let s = await state(subscriptionId, payment.id);
    expect(s.payment.status).toBe('PENDING');
    expect(s.invoice.status).toBe('OPEN');
    expect(await prisma.paymentEvent.count()).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: 'payment.succeeded' } })).toBe(0);

    spy.mockRestore();
    const retry = await sendWebhook(body);
    expect(retry.body.data.result).toBe('processed');
    s = await state(subscriptionId, payment.id);
    expect(s.subscription.status).toBe('ACTIVE');
  });
});

describe('POST /webhooks/payments: signature verification', () => {
  it.each([
    ['missing signature headers', () => ({})],
    ['wrong secret', (body: string) => new MockPaymentProvider('x'.repeat(40), 300).signWebhook(body, nowSeconds())],
    ['stale timestamp (replayed old webhook)', (body: string) => provider.signWebhook(body, nowSeconds() - 3600)],
    ['timestamp far in the future', (body: string) => provider.signWebhook(body, nowSeconds() + 3600)],
    ['garbage signature', () => ({ 'x-webhook-timestamp': String(nowSeconds()), 'x-webhook-signature': 'v1=nothex' })],
  ])('rejects %s with 401 and stores nothing', async (_label, makeHeaders) => {
    const { subscriptionId, payment } = await checkedOut();
    const body = JSON.stringify(succeeded(payment));
    const res = await sendWebhook(body, { headers: makeHeaders(body) });

    expect(res.status).toBe(401);
    expect(res.body.error).toMatchObject({ code: 'UNAUTHENTICATED', message: 'Invalid webhook signature' });
    expect(await prisma.paymentEvent.count()).toBe(0);
    expect((await state(subscriptionId, payment.id)).payment.status).toBe('PENDING');
  });

  it('rejects a tampered body (amount changed after signing)', async () => {
    const { payment } = await checkedOut();
    const original = JSON.stringify(succeeded(payment, { amountMinor: 100 }));
    const headers = provider.signWebhook(original, nowSeconds());
    const tampered = original.replace('"amountMinor":100', '"amountMinor":600000');
    const res = await sendWebhook(tampered, { headers });
    expect(res.status).toBe(401);
    expect(await prisma.payment.findFirst({ where: { status: 'SUCCEEDED' } })).toBeNull();
  });

  it('rejects a non-JSON content type (body not captured, so it cannot be verified)', async () => {
    const { payment } = await checkedOut();
    const body = JSON.stringify(succeeded(payment));
    const res = await request(app).post('/api/v1/webhooks/payments')
      .set('Content-Type', 'text/plain').set(provider.signWebhook(body, nowSeconds())).send(body);
    expect(res.status).toBe(401);
  });

  it('returns 400 for a correctly signed but malformed event, and 413 for an oversized body', async () => {
    const bad = await sendWebhook('{"id":"evt_1","type":"payment.succeeded"');
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('BAD_REQUEST');

    const missing = await sendWebhook({ id: 'evt_2', type: 'payment.succeeded', data: { paymentId: 'mock_pay_x' } });
    expect(missing.status).toBe(400);

    const huge = await sendWebhook({ id: 'evt_3', type: 'x', padding: 'a'.repeat(110 * 1024) });
    expect(huge.status).toBe(413);
  });

  it('stores and ignores a signed event of an unhandled type', async () => {
    const res = await sendWebhook({ id: 'evt_unknown_1', type: 'payout.created', data: {} });
    expect(res.status).toBe(200);
    expect(res.body.data.result).toBe('ignored');
    expect(await prisma.paymentEvent.findFirstOrThrow()).toMatchObject({ result: 'IGNORED', eventType: 'payout.created', paymentId: null });
  });
});

describe('POST /webhooks/payments: amount checks, failures and out-of-order events', () => {
  it.each([
    ['amount', { amountMinor: 599900 }],
    ['currency', { currency: 'USD' }],
  ])('flags a %s mismatch: payment AMOUNT_MISMATCH + refund, invoice NOT paid', async (_label, override) => {
    const { branch, subscriptionId, payment } = await checkedOut();
    await completeInstallation(subscriptionId, branch.id);
    const res = await sendWebhook(succeeded(payment, override));

    expect(res.body.data.result).toBe('flagged');
    const s = await state(subscriptionId, payment.id);
    expect(s.payment).toMatchObject({ status: 'AMOUNT_MISMATCH', refundRequired: true });
    expect(s.payment.refundReason).toMatch(/expected 600000 INR/);
    expect(s.invoice.status).toBe('OPEN');
    expect(s.subscription.status).toBe('PENDING'); // never activated on a wrong amount
    expect(await prisma.paymentEvent.findFirstOrThrow()).toMatchObject({ result: 'FLAGGED' });
    expect(await prisma.auditLog.count({ where: { action: 'payment.flagged' } })).toBe(1);
  });

  it('records a failure; the customer can then pay with a new attempt', async () => {
    const { user, invoiceId, subscriptionId, payment } = await checkedOut();
    const res = await sendWebhook(failed(payment, 'Insufficient funds'));
    expect(res.body.data.result).toBe('processed');
    let s = await state(subscriptionId, payment.id);
    expect(s.payment).toMatchObject({ status: 'FAILED', failureReason: 'Insufficient funds' });
    expect(s.invoice.status).toBe('OPEN');

    const second = await checkout(user, invoiceId);
    await sendWebhook(succeeded(second));
    s = await state(subscriptionId, payment.id);
    expect(s.invoice).toMatchObject({ status: 'PAID', paidByPaymentId: second.id });
  });

  it('ignores a late failure that arrives after the success (success is final)', async () => {
    const { subscriptionId, payment } = await checkedOut();
    await sendWebhook(succeeded(payment));
    const late = await sendWebhook(failed(payment));

    expect(late.body.data.result).toBe('ignored');
    const s = await state(subscriptionId, payment.id);
    expect(s.payment.status).toBe('SUCCEEDED');
    expect(s.invoice.status).toBe('PAID');
  });

  it('accepts a success that arrives after a failure report for the same payment', async () => {
    const { subscriptionId, payment } = await checkedOut();
    await sendWebhook(failed(payment));
    const res = await sendWebhook(succeeded(payment));

    expect(res.body.data.result).toBe('processed');
    const s = await state(subscriptionId, payment.id);
    expect(s.payment).toMatchObject({ status: 'SUCCEEDED', failureReason: null });
    expect(s.invoice.status).toBe('PAID');
  });

  it('flags a delayed success for a subscription cancelled meanwhile: refund, no activation', async () => {
    const { user, subscriptionId, payment } = await checkedOut();
    const cancel = await request(app).post(`/api/v1/subscriptions/${subscriptionId}/cancel`).set(auth(user)).send({ reason: 'Changed my mind' });
    expect(cancel.status).toBe(200);

    const res = await sendWebhook(succeeded(payment));
    expect(res.body.data.result).toBe('flagged');
    const s = await state(subscriptionId, payment.id);
    expect(s.payment).toMatchObject({ status: 'SUCCEEDED', refundRequired: true });
    expect(s.payment.refundReason).toMatch(/cancelled/);
    expect(s.invoice.status).toBe('VOID');
    expect(s.subscription.status).toBe('CANCELLED');
  });

  it('flags a second successful payment for an already-paid invoice (customer charged twice)', async () => {
    const { user, invoiceId, subscriptionId, payment } = await checkedOut();
    const second = await checkout(user, invoiceId); // e.g. paid again in another tab
    await sendWebhook(succeeded(payment));
    const res = await sendWebhook(succeeded(second));

    expect(res.body.data.result).toBe('flagged');
    const s = await state(subscriptionId, second.id);
    expect(s.payment).toMatchObject({ status: 'SUCCEEDED', refundRequired: true, refundReason: 'Invoice was already paid by another payment' });
    expect(s.invoice.paidByPaymentId).toBe(payment.id); // first payment still settles it
  });

  it('ignores a repeated success for the same payment under a new event id', async () => {
    const { payment } = await checkedOut();
    await sendWebhook(succeeded(payment));
    const res = await sendWebhook(succeeded(payment));
    expect(res.body.data.result).toBe('ignored');
    expect(await prisma.auditLog.count({ where: { action: 'payment.succeeded' } })).toBe(1);
  });
});

describe('POST /dev/mock-payments/:id/simulate (mock provider simulator)', () => {
  // The simulator delivers over real HTTP, so the app must be listening.
  let server: Server;
  beforeAll((done) => {
    server = app.listen(0, '127.0.0.1', done);
  });
  afterAll((done) => {
    server.close(done);
  });

  const simulate = (user: { id: string; role: Role }, paymentId: string, body: object) =>
    request(server).post(`/api/v1/dev/mock-payments/${paymentId}/simulate`).set(auth(user)).send(body);

  it('sends a real signed success webhook that pays the invoice', async () => {
    const { user, subscriptionId, payment } = await checkedOut();
    const res = await simulate(user, payment.id, { outcome: 'success' });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ eventType: 'payment.succeeded', scheduled: false, deliveries: [{ status: 200, result: 'processed' }] });
    expect((await state(subscriptionId, payment.id)).invoice.status).toBe('PAID');
  });

  it('simulates duplicate deliveries, a wrong amount and a failure', async () => {
    const a = await checkedOut();
    const dup = await simulate(a.user, a.payment.id, { outcome: 'success', deliveries: 3 });
    expect(dup.body.data.deliveries.map((d: { result: string }) => d.result).sort()).toEqual(['duplicate', 'duplicate', 'processed']);

    const b = await checkedOut();
    const mismatch = await simulate(b.user, b.payment.id, { outcome: 'amount_mismatch' });
    expect(mismatch.body.data.deliveries[0].result).toBe('flagged');

    const c = await checkedOut();
    const fail = await simulate(c.user, c.payment.id, { outcome: 'failure', failureReason: 'Bank timeout' });
    expect(fail.body.data.deliveries[0].result).toBe('processed');
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: c.payment.id } })).failureReason).toBe('Bank timeout');
  });

  it('schedules a delayed delivery (202) that is processed later', async () => {
    const { user, subscriptionId, payment } = await checkedOut();
    const res = await simulate(user, payment.id, { outcome: 'success', delaySeconds: 1 });
    expect(res.status).toBe(202);
    expect(res.body.data).toMatchObject({ scheduled: true, deliveries: [] });
    expect((await state(subscriptionId, payment.id)).invoice.status).toBe('OPEN');

    const deadline = Date.now() + 8000;
    let status = 'OPEN';
    while (status !== 'PAID' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 200));
      status = (await prisma.invoice.findUniqueOrThrow({ where: { subscriptionId } })).status;
    }
    expect(status).toBe('PAID');
  });

  it("enforces scope and roles: 404 for another customer's payment, 403 for engineers, 400 for bad input", async () => {
    const { branch, payment } = await checkedOut();
    const other = await createCustomerWithLogin(branch.id);
    expect((await simulate(other.user, payment.id, { outcome: 'success' })).status).toBe(404);

    const engineer = await createUser(Role.FIELD_ENGINEER, { branchId: branch.id });
    expect((await simulate(engineer, payment.id, { outcome: 'success' })).status).toBe(403);

    const admin = await createUser(Role.SUPER_ADMIN);
    expect((await simulate(admin, payment.id, { outcome: 'refund' })).status).toBe(400);
    expect((await simulate(admin, payment.id, { outcome: 'success', deliveries: 50 })).status).toBe(400);
    expect(await prisma.paymentEvent.count()).toBe(0);
  });
});

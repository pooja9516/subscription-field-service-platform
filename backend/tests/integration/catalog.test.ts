import request from 'supertest';
import { Role } from '@prisma/client';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { createAddress, createBranch, createCustomer, createSubscription, createUser, resetDatabase, tokenFor } from '../helpers/db';

const app = createApp();
const auth = (user: { id: string; role: Role }) => ({ Authorization: `Bearer ${tokenFor(user)}` });

const planBody = (serviceId: string, overrides: Record<string, unknown> = {}) => ({
  serviceId,
  code: 'FIB-100-12',
  name: 'Fiber 100 Mbps - 12 months',
  priceMinor: 600000,
  durationMonths: 12,
  terms: '12-month lock-in. Router included. Free installation.',
  ...overrides,
});

beforeEach(resetDatabase);

async function seedCatalogue() {
  const sa = await createUser(Role.SUPER_ADMIN);
  const fiber = await request(app).post('/api/v1/services').set(auth(sa)).send({ code: 'fiber', name: 'Fiber Internet' });
  const legacy = await request(app).post('/api/v1/services').set(auth(sa)).send({ code: 'DSL', name: 'DSL Internet' });
  const active = await request(app).post('/api/v1/plans').set(auth(sa)).send(planBody(fiber.body.data.id));
  const retired = await request(app).post('/api/v1/plans').set(auth(sa))
    .send(planBody(fiber.body.data.id, { code: 'FIB-50', name: 'Fiber 50', priceMinor: 400000 }));
  const dslPlan = await request(app).post('/api/v1/plans').set(auth(sa))
    .send(planBody(legacy.body.data.id, { code: 'DSL-8', name: 'DSL 8', priceMinor: 200000 }));
  await request(app).patch(`/api/v1/plans/${retired.body.data.id}`).set(auth(sa)).send({ isActive: false }).expect(200);
  await request(app).patch(`/api/v1/services/${legacy.body.data.id}`).set(auth(sa)).send({ isActive: false }).expect(200);
  return {
    sa,
    fiberId: fiber.body.data.id as string,
    legacyId: legacy.body.data.id as string,
    activePlanId: active.body.data.id as string,
    retiredPlanId: retired.body.data.id as string,
    dslPlanId: dslPlan.body.data.id as string,
  };
}

describe('catalogue management (super admin)', () => {
  it('creates services and plans, normalising codes and defaulting currency to INR', async () => {
    const { sa, fiberId, activePlanId } = await seedCatalogue();
    const plan = await request(app).get(`/api/v1/plans/${activePlanId}`).set(auth(sa));
    expect(plan.body.data).toMatchObject({
      serviceId: fiberId,
      code: 'FIB-100-12',
      priceMinor: 600000,
      currency: 'INR',
      durationMonths: 12,
      service: { code: 'FIBER', name: 'Fiber Internet' },
    });
    expect(await prisma.auditLog.count({ where: { action: 'plan.created' } })).toBe(3);
  });

  it('rejects duplicates with 409', async () => {
    const { sa, fiberId } = await seedCatalogue();
    expect((await request(app).post('/api/v1/services').set(auth(sa)).send({ code: 'FIBER', name: 'Other' })).status).toBe(409);
    expect((await request(app).post('/api/v1/plans').set(auth(sa)).send(planBody(fiberId))).status).toBe(409);
    expect((await request(app).post('/api/v1/plans').set(auth(sa))
      .send(planBody(fiberId, { code: 'NEW-CODE' }))).status).toBe(409); // same name within service
  });

  it.each([
    ['fractional price', { priceMinor: 100.5 }, 'priceMinor'],
    ['negative price', { priceMinor: -1 }, 'priceMinor'],
    ['price as a string', { priceMinor: '600000' }, 'priceMinor'],
    ['unsupported currency', { currency: 'USD' }, 'currency'],
    ['zero duration', { durationMonths: 0 }, 'durationMonths'],
    ['too-short terms', { terms: 'none' }, 'terms'],
  ])('validates plan input: %s', async (_label, override, field) => {
    const sa = await createUser(Role.SUPER_ADMIN);
    const service = await prisma.service.create({ data: { code: 'S1', name: 'S1' } });
    const res = await request(app).post('/api/v1/plans').set(auth(sa)).send(planBody(service.id, override));
    expect(res.status).toBe(400);
    expect(res.body.error.details.map((d: { path: string }) => d.path)).toContain(field);
  });

  it('refuses a plan under an inactive service (422) and changes to immutable fields (400)', async () => {
    const { sa, legacyId, activePlanId, fiberId } = await seedCatalogue();
    expect((await request(app).post('/api/v1/plans').set(auth(sa)).send(planBody(legacyId, { code: 'DSL-16', name: 'DSL 16' }))).status).toBe(422);
    for (const body of [{ code: 'X-1' }, { serviceId: legacyId }, { currency: 'INR' }]) {
      expect((await request(app).patch(`/api/v1/plans/${activePlanId}`).set(auth(sa)).send(body)).status).toBe(400);
    }
    expect((await request(app).patch(`/api/v1/services/${fiberId}`).set(auth(sa)).send({ code: 'NEW' })).status).toBe(400);
  });

  it('forbids catalogue changes for every other role', async () => {
    const { fiberId, activePlanId } = await seedCatalogue();
    for (const role of [Role.BRANCH_ADMIN, Role.FIELD_ENGINEER, Role.CUSTOMER]) {
      const user = await createUser(role);
      expect((await request(app).post('/api/v1/services').set(auth(user)).send({ code: 'X', name: 'X' })).status).toBe(403);
      expect((await request(app).post('/api/v1/plans').set(auth(user)).send(planBody(fiberId, { code: 'Z' }))).status).toBe(403);
      expect((await request(app).patch(`/api/v1/plans/${activePlanId}`).set(auth(user)).send({ priceMinor: 1 })).status).toBe(403);
    }
  });
});

describe('catalogue visibility', () => {
  it('shows customers only active plans of active services', async () => {
    const { fiberId, activePlanId, retiredPlanId, dslPlanId, legacyId } = await seedCatalogue();
    const customer = await createUser(Role.CUSTOMER);

    const plans = await request(app).get('/api/v1/plans').set(auth(customer));
    expect(plans.body.data.map((p: { id: string }) => p.id)).toEqual([activePlanId]);

    // Asking explicitly for inactive items does not bypass the rule.
    const sneaky = await request(app).get('/api/v1/plans?isActive=false').set(auth(customer));
    expect(sneaky.body.data).toEqual([]);

    expect((await request(app).get(`/api/v1/plans/${retiredPlanId}`).set(auth(customer))).status).toBe(404);
    expect((await request(app).get(`/api/v1/plans/${dslPlanId}`).set(auth(customer))).status).toBe(404);
    expect((await request(app).get(`/api/v1/services/${legacyId}`).set(auth(customer))).status).toBe(404);

    const services = await request(app).get('/api/v1/services').set(auth(customer));
    expect(services.body.data.map((s: { id: string }) => s.id)).toEqual([fiberId]);

    const fiber = await request(app).get(`/api/v1/services/${fiberId}`).set(auth(customer));
    expect(fiber.body.data.plans.map((p: { id: string }) => p.id)).toEqual([activePlanId]);
  });

  it('shows the super admin the full catalogue, filterable', async () => {
    const { sa, retiredPlanId, dslPlanId } = await seedCatalogue();
    const inactive = await request(app).get('/api/v1/plans?isActive=false').set(auth(sa));
    expect(inactive.body.data.map((p: { id: string }) => p.id)).toEqual([retiredPlanId]);
    const all = await request(app).get('/api/v1/plans').set(auth(sa));
    expect(all.body.meta.total).toBe(3);
    expect((await request(app).get(`/api/v1/plans/${dslPlanId}`).set(auth(sa))).status).toBe(200);
  });

  it('requires authentication', async () => {
    expect((await request(app).get('/api/v1/plans')).status).toBe(401);
  });
});

describe('plan changes and existing subscriptions (snapshot rule)', () => {
  it('changing a plan price is audited and does not change existing subscriptions', async () => {
    const sa = await createUser(Role.SUPER_ADMIN);
    const branch = await createBranch();
    const customer = await createCustomer(branch.id);
    const address = await createAddress(customer.id);
    const subscription = await createSubscription(customer.id, address.id); // snapshot price 100000

    const res = await request(app).patch(`/api/v1/plans/${subscription.planId}`).set(auth(sa))
      .send({ priceMinor: 150000, terms: 'New terms apply to new purchases only.' });
    expect(res.status).toBe(200);
    expect(res.body.data.priceMinor).toBe(150000);

    const after = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    expect(after.priceMinorSnapshot).toBe(100000);
    expect(after.termsSnapshot).toBe('Standard terms');

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'plan.updated', entityId: subscription.planId } });
    expect(audit.metadata).toMatchObject({ changes: { priceMinor: { from: 100000, to: 150000 } } });
  });
});

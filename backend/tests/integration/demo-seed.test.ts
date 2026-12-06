import request from 'supertest';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { loginRateLimiter } from '../../src/modules/auth/auth.routes';
import { DEMO_EMAILS, seedDemoData } from '../../prisma/seed-demo';
import { resetDatabase } from '../helpers/db';

const app = createApp();
const password = 'demo-password-2026';

beforeEach(async () => {
  await resetDatabase();
  loginRateLimiter.reset();
});

const login = async (email: string) => {
  const res = await request(app).post('/api/v1/auth/login').send({ email, password });
  expect(res.status).toBe(200);
  return { Authorization: `Bearer ${res.body.data.accessToken as string}` };
};

describe('demo seed (prisma/seed-demo.ts)', () => {
  it('creates a usable catalogue and one login per role, and is safe to run twice', async () => {
    const first = await seedDemoData(prisma, { password, bcryptRounds: 4 });
    expect(first.created.length).toBeGreaterThan(0);

    const second = await seedDemoData(prisma, { password, bcryptRounds: 4 });
    expect(second.created).toEqual([]);
    expect(await prisma.plan.count()).toBe(3);
    expect(await prisma.user.count()).toBe(3);
    expect(await prisma.auditLog.count({ where: { action: 'demo.seeded' } })).toBe(1);

    // The engineer and branch admin are in the demo branch and can sign in.
    const engineer = await login(DEMO_EMAILS.engineer);
    expect((await request(app).get('/api/v1/auth/me').set(engineer)).body.data.branch.code).toBe('BLR');
    await login(DEMO_EMAILS.branchAdmin);
  });

  it('gives the demo customer two addresses and lets them buy a plan through the API', async () => {
    await seedDemoData(prisma, { password, bcryptRounds: 4 });
    const customer = await login(DEMO_EMAILS.customer);

    const me = await request(app).get('/api/v1/auth/me').set(customer);
    const customerId = me.body.data.customer.id as string;
    const addresses = await request(app).get(`/api/v1/customers/${customerId}/addresses`).set(customer);
    expect(addresses.body.data).toHaveLength(2);

    const plans = await request(app).get('/api/v1/plans').set(customer);
    const plan = plans.body.data.find((p: { code: string }) => p.code === 'FIBRE-100-12M');

    const bought = await request(app).post('/api/v1/subscriptions').set(customer).send({ planId: plan.id, addressId: addresses.body.data[0].id });
    expect(bought.status).toBe(201);
    expect(bought.body.data).toMatchObject({ status: 'PENDING', priceMinorSnapshot: 600_000 });
  });

  it('refuses a weak password before writing anything', async () => {
    await expect(seedDemoData(prisma, { password: 'short1' })).rejects.toThrow(/at least 12 characters/);
    await expect(seedDemoData(prisma, { password: 'onlylettersnodigits' })).rejects.toThrow(/a letter and a number/);
    expect(await prisma.branch.count()).toBe(0);
  });
});

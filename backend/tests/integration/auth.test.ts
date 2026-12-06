import request from 'supertest';
import { Role } from '@prisma/client';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { loginRateLimiter } from '../../src/modules/auth/auth.routes';
import { env } from '../../src/config/env';
import { createBranch, createUser, resetDatabase } from '../helpers/db';

const app = createApp();

beforeEach(async () => {
  await resetDatabase();
  loginRateLimiter.reset();
});

const registration = (branchId: string, overrides: Record<string, unknown> = {}) => ({
  email: 'Asha.Rao@Example.com',
  password: 'Secret123',
  fullName: 'Asha Rao',
  phone: '+91 98450 12345',
  branchId,
  ...overrides,
});

describe('POST /auth/register', () => {
  it('creates a CUSTOMER login and its customer profile together, and returns a usable token', async () => {
    const branch = await createBranch();
    const res = await request(app).post('/api/v1/auth/register').send(registration(branch.id));

    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ tokenType: 'Bearer', expiresIn: env.JWT_EXPIRES_IN_SECONDS });
    expect(res.body.data.user).toMatchObject({ email: 'asha.rao@example.com', role: 'CUSTOMER', branchId: null });
    expect(res.body.data.user.passwordHash).toBeUndefined();

    const customer = await prisma.customer.findUnique({ where: { userId: res.body.data.user.id } });
    expect(customer).toMatchObject({ branchId: branch.id, fullName: 'Asha Rao', email: 'asha.rao@example.com' });

    const stored = await prisma.user.findUniqueOrThrow({ where: { id: res.body.data.user.id } });
    expect(stored.passwordHash).not.toBe('Secret123');

    const me = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${res.body.data.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body.data.customer).toEqual({ id: customer!.id, branchId: branch.id });

    const audit = await prisma.auditLog.findFirst({ where: { action: 'customer.registered' } });
    expect(audit).toMatchObject({ entityId: customer!.id, actorId: res.body.data.user.id, branchId: branch.id });
  });

  it('ignores an injected role: registration can only create customers', async () => {
    const branch = await createBranch();
    const res = await request(app).post('/api/v1/auth/register').send(registration(branch.id, { role: 'SUPER_ADMIN' }));
    expect(res.status).toBe(201);
    expect(res.body.data.user.role).toBe('CUSTOMER');
  });

  it('rejects a duplicate email regardless of letter case (409) without creating a second customer', async () => {
    const branch = await createBranch();
    await request(app).post('/api/v1/auth/register').send(registration(branch.id)).expect(201);
    const res = await request(app).post('/api/v1/auth/register').send(registration(branch.id, { email: 'ASHA.RAO@example.com' }));
    expect(res.status).toBe(409);
    expect(await prisma.customer.count()).toBe(1);
  });

  it('rejects an unknown or inactive branch (422) and rolls back completely', async () => {
    const inactive = await prisma.branch.create({ data: { code: 'OLD', name: 'Closed branch', isActive: false } });
    const res1 = await request(app).post('/api/v1/auth/register').send(registration(inactive.id));
    const res2 = await request(app).post('/api/v1/auth/register').send(registration('3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e'));
    expect(res1.status).toBe(422);
    expect(res2.status).toBe(422);
    expect(await prisma.user.count()).toBe(0);
  });

  it.each([
    ['weak password', { password: 'password' }, 'password'],
    ['short password', { password: 'ab1' }, 'password'],
    ['password over 72 bytes', { password: `${'é'.repeat(37)}1` }, 'password'],
    ['invalid email', { email: 'not-an-email' }, 'email'],
    ['invalid phone', { phone: 'call me' }, 'phone'],
    ['invalid branch id', { branchId: '123' }, 'branchId'],
  ])('returns 400 for %s', async (_label, override, field) => {
    const branch = await createBranch();
    const res = await request(app).post('/api/v1/auth/register').send(registration(branch.id, override));
    expect(res.status).toBe(400);
    expect(res.body.error.details.map((d: { path: string }) => d.path)).toContain(field);
  });
});

describe('POST /auth/login', () => {
  it('returns a token for valid credentials (email is case-insensitive)', async () => {
    const user = await createUser(Role.BRANCH_ADMIN, { password: 'Office123' });
    const res = await request(app).post('/api/v1/auth/login').send({ email: user.email.toUpperCase(), password: 'Office123' });
    expect(res.status).toBe(200);
    expect(res.body.data.user).toMatchObject({ id: user.id, role: 'BRANCH_ADMIN' });
    expect(res.body.data.user.passwordHash).toBeUndefined();
  });

  it('gives the same 401 for wrong password, unknown email and deactivated user', async () => {
    const active = await createUser(Role.CUSTOMER, { password: 'Right123' });
    const inactive = await createUser(Role.CUSTOMER, { password: 'Right123', isActive: false });

    const attempts = [
      { email: active.email, password: 'Wrong123' },
      { email: 'nobody@test.local', password: 'Right123' },
      { email: inactive.email, password: 'Right123' },
    ];
    for (const body of attempts) {
      const res = await request(app).post('/api/v1/auth/login').send(body);
      expect(res.status).toBe(401);
      expect(res.body.error).toMatchObject({ code: 'UNAUTHENTICATED', message: 'Invalid email or password' });
    }
  });

  it('rate-limits repeated attempts for the same email (429 with Retry-After)', async () => {
    const user = await createUser(Role.CUSTOMER, { password: 'Right123' });
    for (let i = 0; i < env.AUTH_RATE_LIMIT_MAX; i++) {
      await request(app).post('/api/v1/auth/login').send({ email: user.email, password: 'Wrong123' }).expect(401);
    }
    const blocked = await request(app).post('/api/v1/auth/login').send({ email: user.email, password: 'Right123' });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('TOO_MANY_REQUESTS');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);

    // A different account from the same client is not affected.
    const other = await createUser(Role.CUSTOMER, { password: 'Right123' });
    await request(app).post('/api/v1/auth/login').send({ email: other.email, password: 'Right123' }).expect(200);
  });
});

describe('GET /auth/me and POST /auth/change-password', () => {
  async function loginAs(email: string, password: string) {
    const res = await request(app).post('/api/v1/auth/login').send({ email, password });
    return res.body.data.accessToken as string;
  }

  it('returns the profile with branch for staff and never the password hash', async () => {
    const engineer = await createUser(Role.FIELD_ENGINEER, { password: 'Field1234' });
    const token = await loginAs(engineer.email, 'Field1234');
    const res = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: engineer.id, role: 'FIELD_ENGINEER', branch: { id: engineer.branchId }, customer: null });
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|\$2[aby]\$/);
  });

  it('requires authentication for /me', async () => {
    expect((await request(app).get('/api/v1/auth/me')).status).toBe(401);
  });

  it('changes the password only when the current one is correct', async () => {
    const user = await createUser(Role.CUSTOMER, { password: 'OldPass123' });
    const token = await loginAs(user.email, 'OldPass123');

    const wrong = await request(app).post('/api/v1/auth/change-password').set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: 'Nope12345', newPassword: 'NewPass456' });
    expect(wrong.status).toBe(400);

    const same = await request(app).post('/api/v1/auth/change-password').set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: 'OldPass123', newPassword: 'OldPass123' });
    expect(same.status).toBe(400);

    await request(app).post('/api/v1/auth/change-password').set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: 'OldPass123', newPassword: 'NewPass456' }).expect(204);

    await request(app).post('/api/v1/auth/login').send({ email: user.email, password: 'OldPass123' }).expect(401);
    await request(app).post('/api/v1/auth/login').send({ email: user.email, password: 'NewPass456' }).expect(200);
    expect(await prisma.auditLog.count({ where: { action: 'user.password_changed', entityId: user.id } })).toBe(1);
  });
});

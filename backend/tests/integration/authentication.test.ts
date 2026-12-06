import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { Role } from '@prisma/client';
import { authenticate } from '../../src/middleware/authenticate';
import { requireRole } from '../../src/middleware/authorize';
import { requestId } from '../../src/middleware/request-id';
import { errorHandler } from '../../src/middleware/error-handler';
import { prisma } from '../../src/lib/prisma';
import { env } from '../../src/config/env';
import { createUser, resetDatabase, tokenFor } from '../helpers/db';

/** A protected route using the real authenticate + requireRole middleware. */
const app = express();
app.use(requestId);
app.get('/office-only', authenticate, requireRole(Role.SUPER_ADMIN, Role.BRANCH_ADMIN), (req, res) => {
  res.json({ user: req.user });
});
app.use(errorHandler);

beforeEach(resetDatabase);

describe('authenticate + requireRole (real database)', () => {
  it('accepts a valid token and loads role and branch from the database', async () => {
    const admin = await createUser(Role.BRANCH_ADMIN);
    const res = await request(app).get('/office-only').set('Authorization', `Bearer ${tokenFor(admin)}`);
    expect(res.status).toBe(200);
    expect(res.body.user).toEqual({ id: admin.id, role: 'BRANCH_ADMIN', branchId: admin.branchId });
  });

  it.each([
    ['no Authorization header', undefined],
    ['wrong scheme', 'Basic dXNlcjpwYXNz'],
    ['garbage token', 'Bearer not.a.jwt'],
  ])('returns 401 for %s', async (_label, header) => {
    const req = request(app).get('/office-only');
    if (header) req.set('Authorization', header);
    const res = await req;
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('returns 401 for an expired token', async () => {
    const admin = await createUser(Role.SUPER_ADMIN);
    const expired = jwt.sign({ role: admin.role, exp: Math.floor(Date.now() / 1000) - 1 }, env.JWT_SECRET, {
      subject: admin.id, issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE,
    });
    const res = await request(app).get('/office-only').set('Authorization', `Bearer ${expired}`);
    expect(res.status).toBe(401);
  });

  it('returns 401 for a correctly signed token whose user no longer exists', async () => {
    const token = tokenFor({ id: '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e', role: Role.SUPER_ADMIN });
    const res = await request(app).get('/office-only').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  it('returns 401 immediately after a user is deactivated, even with an unexpired token', async () => {
    const admin = await createUser(Role.BRANCH_ADMIN);
    const token = tokenFor(admin);
    expect((await request(app).get('/office-only').set('Authorization', `Bearer ${token}`)).status).toBe(200);

    await prisma.user.update({ where: { id: admin.id }, data: { isActive: false } });
    const res = await request(app).get('/office-only').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  it('returns 403 for authenticated roles that are not allowed', async () => {
    for (const role of [Role.CUSTOMER, Role.FIELD_ENGINEER]) {
      const user = await createUser(role);
      const res = await request(app).get('/office-only').set('Authorization', `Bearer ${tokenFor(user)}`);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }
  });

  it('uses the role from the database, not the role claimed in the token', async () => {
    // Customer was demoted/created as CUSTOMER, but holds a token claiming SUPER_ADMIN
    // (e.g. issued before a role change). The database role wins.
    const customer = await createUser(Role.CUSTOMER);
    const staleToken = tokenFor({ id: customer.id, role: Role.SUPER_ADMIN });
    const res = await request(app).get('/office-only').set('Authorization', `Bearer ${staleToken}`);
    expect(res.status).toBe(403);
  });
});

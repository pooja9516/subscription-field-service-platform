import request from 'supertest';
import { Role } from '@prisma/client';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { createAssignedJob, createBranch, createUser, resetDatabase, tokenFor } from '../helpers/db';
import { seedSuperAdmin } from '../../prisma/seed';

const app = createApp();
const auth = (user: { id: string; role: Role }) => ({ Authorization: `Bearer ${tokenFor(user)}` });

const newStaff = (overrides: Record<string, unknown> = {}) => ({
  email: `staff${Math.random().toString(36).slice(2, 8)}@test.local`,
  password: 'Staff1234',
  fullName: 'New Staff',
  role: 'FIELD_ENGINEER',
  ...overrides,
});

beforeEach(resetDatabase);

describe('POST /users (create staff)', () => {
  it('lets a super admin create staff of any role, with branch rules enforced', async () => {
    const sa = await createUser(Role.SUPER_ADMIN);
    const branch = await createBranch();

    const admin = await request(app).post('/api/v1/users').set(auth(sa)).send(newStaff({ role: 'BRANCH_ADMIN', branchId: branch.id }));
    expect(admin.status).toBe(201);
    expect(admin.body.data).toMatchObject({ role: 'BRANCH_ADMIN', branchId: branch.id, isActive: true });
    expect(admin.body.data.passwordHash).toBeUndefined();

    const sa2 = await request(app).post('/api/v1/users').set(auth(sa)).send(newStaff({ role: 'SUPER_ADMIN' }));
    expect(sa2.status).toBe(201);
    expect(sa2.body.data.branchId).toBeNull();

    const noBranch = await request(app).post('/api/v1/users').set(auth(sa)).send(newStaff({ role: 'FIELD_ENGINEER' }));
    expect(noBranch.status).toBe(400);
    const saWithBranch = await request(app).post('/api/v1/users').set(auth(sa)).send(newStaff({ role: 'SUPER_ADMIN', branchId: branch.id }));
    expect(saWithBranch.status).toBe(400);

    expect(await prisma.auditLog.count({ where: { action: 'user.created', actorId: sa.id } })).toBe(2);
  });

  it('cannot create CUSTOMER accounts through the staff endpoint', async () => {
    const sa = await createUser(Role.SUPER_ADMIN);
    const res = await request(app).post('/api/v1/users').set(auth(sa)).send(newStaff({ role: 'CUSTOMER' }));
    expect(res.status).toBe(400);
  });

  it('lets a branch admin create engineers only, and only in their own branch', async () => {
    const ba = await createUser(Role.BRANCH_ADMIN);
    const otherBranch = await createBranch();

    const ok = await request(app).post('/api/v1/users').set(auth(ba)).send(newStaff());
    expect(ok.status).toBe(201);
    expect(ok.body.data.branchId).toBe(ba.branchId); // defaulted to own branch

    const elsewhere = await request(app).post('/api/v1/users').set(auth(ba)).send(newStaff({ branchId: otherBranch.id }));
    expect(elsewhere.status).toBe(403);

    for (const role of ['BRANCH_ADMIN', 'SUPER_ADMIN']) {
      const res = await request(app).post('/api/v1/users').set(auth(ba)).send(newStaff({ role, branchId: ba.branchId }));
      expect(res.status).toBe(403);
    }
  });

  it('rejects a duplicate email with 409', async () => {
    const sa = await createUser(Role.SUPER_ADMIN);
    const body = newStaff({ role: 'SUPER_ADMIN' });
    await request(app).post('/api/v1/users').set(auth(sa)).send(body).expect(201);
    const res = await request(app).post('/api/v1/users').set(auth(sa)).send({ ...body, email: body.email.toUpperCase() });
    expect(res.status).toBe(409);
  });

  it('is forbidden for engineers and customers', async () => {
    for (const role of [Role.FIELD_ENGINEER, Role.CUSTOMER]) {
      const user = await createUser(role);
      const res = await request(app).post('/api/v1/users').set(auth(user)).send(newStaff());
      expect(res.status).toBe(403);
    }
  });
});

describe('GET /users and GET /users/:id (scoping)', () => {
  it('shows a branch admin only their own branch; asking for another branch returns nothing', async () => {
    const ba = await createUser(Role.BRANCH_ADMIN);
    const mine = await createUser(Role.FIELD_ENGINEER, { branchId: ba.branchId! });
    const theirs = await createUser(Role.FIELD_ENGINEER);

    const res = await request(app).get('/api/v1/users').set(auth(ba));
    expect(res.status).toBe(200);
    const ids = res.body.data.map((u: { id: string }) => u.id);
    expect(ids).toEqual(expect.arrayContaining([ba.id, mine.id]));
    expect(ids).not.toContain(theirs.id);

    const other = await request(app).get(`/api/v1/users?branchId=${theirs.branchId}`).set(auth(ba));
    expect(other.status).toBe(200);
    expect(other.body.data).toEqual([]);
    expect(other.body.meta.total).toBe(0);

    expect((await request(app).get(`/api/v1/users/${mine.id}`).set(auth(ba))).status).toBe(200);
    expect((await request(app).get(`/api/v1/users/${theirs.id}`).set(auth(ba))).status).toBe(404);
  });

  it('lets a super admin filter by role and paginates with meta', async () => {
    const sa = await createUser(Role.SUPER_ADMIN);
    for (let i = 0; i < 3; i++) await createUser(Role.FIELD_ENGINEER);
    await createUser(Role.CUSTOMER);

    const res = await request(app).get('/api/v1/users?role=FIELD_ENGINEER&page=1&pageSize=2').set(auth(sa));
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.meta).toEqual({ page: 1, pageSize: 2, total: 3 });
    expect(res.body.data.every((u: { role: string }) => u.role === 'FIELD_ENGINEER')).toBe(true);
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
  });

  it('rejects invalid query parameters', async () => {
    const sa = await createUser(Role.SUPER_ADMIN);
    expect((await request(app).get('/api/v1/users?pageSize=500').set(auth(sa))).status).toBe(400);
    expect((await request(app).get('/api/v1/users/not-a-uuid').set(auth(sa))).status).toBe(400);
  });
});

describe('PATCH /users/:id', () => {
  it('deactivates an engineer, who can then no longer log in or use old tokens', async () => {
    const ba = await createUser(Role.BRANCH_ADMIN);
    const eng = await createUser(Role.FIELD_ENGINEER, { branchId: ba.branchId!, password: 'Field1234' });
    const engToken = tokenFor(eng);

    const res = await request(app).patch(`/api/v1/users/${eng.id}`).set(auth(ba)).send({ isActive: false });
    expect(res.status).toBe(200);
    expect(res.body.data.isActive).toBe(false);

    await request(app).post('/api/v1/auth/login').send({ email: eng.email, password: 'Field1234' }).expect(401);
    await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${engToken}`).expect(401);

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'user.deactivated', entityId: eng.id } });
    expect(audit.metadata).toEqual({ changes: { isActive: { from: true, to: false } } });
  });

  it('blocks deactivating or moving an engineer who still has open jobs (409)', async () => {
    const sa = await createUser(Role.SUPER_ADMIN);
    const eng = await createUser(Role.FIELD_ENGINEER);
    await createAssignedJob(eng);
    const otherBranch = await createBranch();

    const deactivate = await request(app).patch(`/api/v1/users/${eng.id}`).set(auth(sa)).send({ isActive: false });
    expect(deactivate.status).toBe(409);
    expect(deactivate.body.error.details).toEqual({ openJobs: 1 });

    const move = await request(app).patch(`/api/v1/users/${eng.id}`).set(auth(sa)).send({ branchId: otherBranch.id });
    expect(move.status).toBe(409);

    const unchanged = await prisma.user.findUniqueOrThrow({ where: { id: eng.id } });
    expect(unchanged).toMatchObject({ isActive: true, branchId: eng.branchId });
  });

  it('does not let anyone deactivate their own account', async () => {
    const sa = await createUser(Role.SUPER_ADMIN);
    const res = await request(app).patch(`/api/v1/users/${sa.id}`).set(auth(sa)).send({ isActive: false });
    expect(res.status).toBe(422);
  });

  it('restricts branch admins to engineers and forbids moving branches', async () => {
    const ba = await createUser(Role.BRANCH_ADMIN);
    const peer = await createUser(Role.BRANCH_ADMIN, { branchId: ba.branchId! });
    const eng = await createUser(Role.FIELD_ENGINEER, { branchId: ba.branchId! });
    const otherBranch = await createBranch();

    expect((await request(app).patch(`/api/v1/users/${peer.id}`).set(auth(ba)).send({ isActive: false })).status).toBe(403);
    expect((await request(app).patch(`/api/v1/users/${eng.id}`).set(auth(ba)).send({ branchId: otherBranch.id })).status).toBe(403);
    expect((await request(app).patch(`/api/v1/users/${eng.id}`).set(auth(ba)).send({ fullName: 'Renamed Eng' })).status).toBe(200);
  });

  it('lets a super admin move an engineer without open jobs to another active branch', async () => {
    const sa = await createUser(Role.SUPER_ADMIN);
    const eng = await createUser(Role.FIELD_ENGINEER);
    const target = await createBranch();
    const res = await request(app).patch(`/api/v1/users/${eng.id}`).set(auth(sa)).send({ branchId: target.id });
    expect(res.status).toBe(200);
    expect(res.body.data.branchId).toBe(target.id);
  });

  it('rejects an empty update', async () => {
    const sa = await createUser(Role.SUPER_ADMIN);
    const eng = await createUser(Role.FIELD_ENGINEER);
    expect((await request(app).patch(`/api/v1/users/${eng.id}`).set(auth(sa)).send({})).status).toBe(400);
  });
});

describe('seed script', () => {
  it('creates the first super admin once and is idempotent', async () => {
    const opts = { email: 'Root@Example.com', password: 'a-long-seed-password-1', fullName: 'Root', bcryptRounds: 4 };
    const first = await seedSuperAdmin(prisma, opts);
    const second = await seedSuperAdmin(prisma, opts);
    expect(first.created).toBe(true);
    expect(second).toEqual({ created: false, userId: first.userId });

    const login = await request(app).post('/api/v1/auth/login').send({ email: 'root@example.com', password: 'a-long-seed-password-1' });
    expect(login.status).toBe(200);
    expect(login.body.data.user.role).toBe('SUPER_ADMIN');
  });

  it('refuses a weak seed password', async () => {
    await expect(seedSuperAdmin(prisma, { email: 'x@y.io', password: 'short', fullName: 'X' })).rejects.toThrow(/12 characters/);
  });
});

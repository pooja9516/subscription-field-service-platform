import request from 'supertest';
import { Role } from '@prisma/client';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { createAssignedJob, createBranch, createUser, resetDatabase, tokenFor } from '../helpers/db';

const app = createApp();
const auth = (user: { id: string; role: Role }) => ({ Authorization: `Bearer ${tokenFor(user)}` });

beforeEach(resetDatabase);

describe('GET /branches/public', () => {
  it('lists only active branches with minimal fields and needs no login', async () => {
    const open = await createBranch('BLR');
    await prisma.branch.create({ data: { code: 'OLD', name: 'Closed', isActive: false } });

    const res = await request(app).get('/api/v1/branches/public');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([{ id: open.id, code: 'BLR', name: open.name }]);
  });
});

describe('POST /branches', () => {
  it('lets a super admin create a branch (code normalised to upper case) and audits it', async () => {
    const sa = await createUser(Role.SUPER_ADMIN);
    const res = await request(app).post('/api/v1/branches').set(auth(sa)).send({ code: ' mys-01 ', name: 'Mysuru' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ code: 'MYS-01', name: 'Mysuru', isActive: true });
    expect(await prisma.auditLog.count({ where: { action: 'branch.created', entityId: res.body.data.id } })).toBe(1);
  });

  it('rejects a duplicate code (409) and an invalid code (400)', async () => {
    const sa = await createUser(Role.SUPER_ADMIN);
    await request(app).post('/api/v1/branches').set(auth(sa)).send({ code: 'HYD', name: 'Hyderabad' }).expect(201);
    expect((await request(app).post('/api/v1/branches').set(auth(sa)).send({ code: 'hyd', name: 'Another' })).status).toBe(409);
    expect((await request(app).post('/api/v1/branches').set(auth(sa)).send({ code: 'H Y D!', name: 'Bad' })).status).toBe(400);
  });

  it('is forbidden for every role except super admin', async () => {
    for (const role of [Role.BRANCH_ADMIN, Role.FIELD_ENGINEER, Role.CUSTOMER]) {
      const user = await createUser(role);
      const res = await request(app).post('/api/v1/branches').set(auth(user)).send({ code: `X${role.length}`, name: 'Nope' });
      expect(res.status).toBe(403);
    }
  });
});

describe('GET /branches and GET /branches/:id', () => {
  it('shows a branch admin only their own branch', async () => {
    const ba = await createUser(Role.BRANCH_ADMIN);
    const other = await createBranch();

    const list = await request(app).get('/api/v1/branches').set(auth(ba));
    expect(list.status).toBe(200);
    expect(list.body.data.map((b: { id: string }) => b.id)).toEqual([ba.branchId]);
    expect(list.body.meta.total).toBe(1);

    expect((await request(app).get(`/api/v1/branches/${ba.branchId}`).set(auth(ba))).status).toBe(200);
    expect((await request(app).get(`/api/v1/branches/${other.id}`).set(auth(ba))).status).toBe(404);
  });

  it('returns branch details with live stats', async () => {
    const sa = await createUser(Role.SUPER_ADMIN);
    const ba = await createUser(Role.BRANCH_ADMIN);
    const eng = await createUser(Role.FIELD_ENGINEER, { branchId: ba.branchId! });
    await createUser(Role.FIELD_ENGINEER, { branchId: ba.branchId!, isActive: false });
    await createAssignedJob(eng); // also creates one customer in the branch

    const res = await request(app).get(`/api/v1/branches/${ba.branchId}`).set(auth(sa));
    expect(res.status).toBe(200);
    expect(res.body.data.stats).toEqual({ activeBranchAdmins: 1, activeEngineers: 1, customers: 1, openInstallationJobs: 1 });
  });

  it('lets a super admin filter by status and search', async () => {
    const sa = await createUser(Role.SUPER_ADMIN);
    await prisma.branch.createMany({
      data: [
        { code: 'CHN', name: 'Chennai' },
        { code: 'PUN', name: 'Pune', isActive: false },
      ],
    });
    const inactive = await request(app).get('/api/v1/branches?isActive=false').set(auth(sa));
    expect(inactive.body.data.map((b: { code: string }) => b.code)).toEqual(['PUN']);
    const search = await request(app).get('/api/v1/branches?search=chen').set(auth(sa));
    expect(search.body.data.map((b: { code: string }) => b.code)).toEqual(['CHN']);
  });

  it('is forbidden for engineers and customers', async () => {
    for (const role of [Role.FIELD_ENGINEER, Role.CUSTOMER]) {
      const user = await createUser(role);
      expect((await request(app).get('/api/v1/branches').set(auth(user))).status).toBe(403);
    }
  });
});

describe('PATCH /branches/:id', () => {
  it('renames a branch and records before/after in the audit log', async () => {
    const sa = await createUser(Role.SUPER_ADMIN);
    const branch = await createBranch('BOM');
    const res = await request(app).patch(`/api/v1/branches/${branch.id}`).set(auth(sa)).send({ name: 'Mumbai Central' });
    expect(res.status).toBe(200);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'branch.updated', entityId: branch.id } });
    expect(audit.metadata).toEqual({ changes: { name: { from: branch.name, to: 'Mumbai Central' } } });
  });

  it('refuses to change the branch code (400)', async () => {
    const sa = await createUser(Role.SUPER_ADMIN);
    const branch = await createBranch('DEL');
    expect((await request(app).patch(`/api/v1/branches/${branch.id}`).set(auth(sa)).send({ code: 'NEW' })).status).toBe(400);
  });

  it('blocks deactivation while the branch has open installation jobs (409)', async () => {
    const sa = await createUser(Role.SUPER_ADMIN);
    const eng = await createUser(Role.FIELD_ENGINEER);
    await createAssignedJob(eng);

    const res = await request(app).patch(`/api/v1/branches/${eng.branchId}`).set(auth(sa)).send({ isActive: false });
    expect(res.status).toBe(409);
    expect(res.body.error.details).toEqual({ openJobs: 1 });
    expect((await prisma.branch.findUniqueOrThrow({ where: { id: eng.branchId! } })).isActive).toBe(true);
  });

  it('deactivates a branch without open work: it disappears from registration and rejects sign-ups', async () => {
    const sa = await createUser(Role.SUPER_ADMIN);
    const branch = await createBranch('GOA');

    const res = await request(app).patch(`/api/v1/branches/${branch.id}`).set(auth(sa)).send({ isActive: false });
    expect(res.status).toBe(200);
    expect(res.body.data.isActive).toBe(false);

    const publicList = await request(app).get('/api/v1/branches/public');
    expect(publicList.body.data).toEqual([]);

    const signup = await request(app).post('/api/v1/auth/register').send({
      email: 'late@test.local', password: 'Secret123', fullName: 'Late Customer', branchId: branch.id,
    });
    expect(signup.status).toBe(422);

    // ...and can be reactivated.
    await request(app).patch(`/api/v1/branches/${branch.id}`).set(auth(sa)).send({ isActive: true }).expect(200);
    expect(await prisma.auditLog.count({ where: { entityId: branch.id, action: { in: ['branch.deactivated', 'branch.activated'] } } })).toBe(2);
  });

  it('returns 404 for an unknown branch and 403 for a branch admin', async () => {
    const sa = await createUser(Role.SUPER_ADMIN);
    const ba = await createUser(Role.BRANCH_ADMIN);
    expect((await request(app).patch('/api/v1/branches/3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e').set(auth(sa)).send({ name: 'Ghost' })).status).toBe(404);
    expect((await request(app).patch(`/api/v1/branches/${ba.branchId}`).set(auth(ba)).send({ name: 'Mine now' })).status).toBe(403);
  });
});

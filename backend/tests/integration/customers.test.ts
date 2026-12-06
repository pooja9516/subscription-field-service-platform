import request from 'supertest';
import { Role } from '@prisma/client';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import {
  createAddress,
  createBranch,
  createCustomer,
  createCustomerWithLogin,
  createSubscription,
  createUser,
  resetDatabase,
  tokenFor,
} from '../helpers/db';

const app = createApp();
const auth = (user: { id: string; role: Role }) => ({ Authorization: `Bearer ${tokenFor(user)}` });

const homeAddress = {
  label: 'Home',
  line1: '12 MG Road',
  city: 'Bengaluru',
  state: 'Karnataka',
  postalCode: '560001',
};

beforeEach(resetDatabase);

describe('customers: create and list (office)', () => {
  it('lets a branch admin create a customer in their own branch only', async () => {
    const ba = await createUser(Role.BRANCH_ADMIN);
    const other = await createBranch();

    const res = await request(app).post('/api/v1/customers').set(auth(ba))
      .send({ fullName: 'Ravi Kumar', email: 'Ravi@Example.com', phone: '+91 98450 00000' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ branchId: ba.branchId, userId: null, email: 'ravi@example.com' });
    expect(await prisma.auditLog.count({ where: { action: 'customer.created', entityId: res.body.data.id } })).toBe(1);

    const elsewhere = await request(app).post('/api/v1/customers').set(auth(ba)).send({ fullName: 'Nope', branchId: other.id });
    expect(elsewhere.status).toBe(403);
  });

  it('requires a super admin to choose an active branch', async () => {
    const sa = await createUser(Role.SUPER_ADMIN);
    const inactive = await prisma.branch.create({ data: { code: 'OFF', name: 'Off', isActive: false } });
    expect((await request(app).post('/api/v1/customers').set(auth(sa)).send({ fullName: 'No Branch' })).status).toBe(400);
    expect((await request(app).post('/api/v1/customers').set(auth(sa)).send({ fullName: 'Closed', branchId: inactive.id })).status).toBe(422);
  });

  it('lists only the branch admin\'s customers, with search', async () => {
    const ba = await createUser(Role.BRANCH_ADMIN);
    const mine = await createCustomer(ba.branchId!);
    const theirs = await createCustomer((await createBranch()).id);

    const all = await request(app).get('/api/v1/customers').set(auth(ba));
    expect(all.body.data.map((c: { id: string }) => c.id)).toEqual([mine.id]);
    expect(all.body.meta.total).toBe(1);

    const otherBranch = await request(app).get(`/api/v1/customers?branchId=${theirs.branchId}`).set(auth(ba));
    expect(otherBranch.body.data).toEqual([]);

    const sa = await createUser(Role.SUPER_ADMIN);
    const search = await request(app).get(`/api/v1/customers?search=${encodeURIComponent(theirs.fullName)}`).set(auth(sa));
    expect(search.body.data.map((c: { id: string }) => c.id)).toEqual([theirs.id]);
  });

  it('forbids customers and engineers from creating or listing customers', async () => {
    for (const role of [Role.CUSTOMER, Role.FIELD_ENGINEER]) {
      const user = await createUser(role);
      expect((await request(app).get('/api/v1/customers').set(auth(user))).status).toBe(403);
      expect((await request(app).post('/api/v1/customers').set(auth(user)).send({ fullName: 'X Y' })).status).toBe(403);
    }
  });
});

describe('customers: read and update (scoping)', () => {
  it('lets a customer read and update only their own record', async () => {
    const branch = await createBranch();
    const me = await createCustomerWithLogin(branch.id);
    const someoneElse = await createCustomerWithLogin(branch.id);

    const own = await request(app).get(`/api/v1/customers/${me.customer.id}`).set(auth(me.user));
    expect(own.status).toBe(200);
    expect(own.body.data.summary).toEqual({ activeAddresses: 0, subscriptions: {} });

    expect((await request(app).get(`/api/v1/customers/${someoneElse.customer.id}`).set(auth(me.user))).status).toBe(404);
    expect((await request(app).patch(`/api/v1/customers/${someoneElse.customer.id}`).set(auth(me.user)).send({ fullName: 'Hacked' })).status).toBe(404);

    const updated = await request(app).patch(`/api/v1/customers/${me.customer.id}`).set(auth(me.user)).send({ phone: '+91 90000 11111' });
    expect(updated.status).toBe(200);
    expect(updated.body.data.phone).toBe('+91 90000 11111');
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'customer.updated', entityId: me.customer.id } });
    expect(audit.actorId).toBe(me.user.id);
  });

  it('rejects attempts to change branch or login link (400)', async () => {
    const branch = await createBranch();
    const me = await createCustomerWithLogin(branch.id);
    const other = await createBranch();
    const res = await request(app).patch(`/api/v1/customers/${me.customer.id}`).set(auth(me.user)).send({ branchId: other.id });
    expect(res.status).toBe(400);
  });

  it('hides other branches\' customers from a branch admin (404) and blocks engineers (403)', async () => {
    const ba = await createUser(Role.BRANCH_ADMIN);
    const foreign = await createCustomer((await createBranch()).id);
    expect((await request(app).get(`/api/v1/customers/${foreign.id}`).set(auth(ba))).status).toBe(404);
    const eng = await createUser(Role.FIELD_ENGINEER);
    expect((await request(app).get(`/api/v1/customers/${foreign.id}`).set(auth(eng))).status).toBe(403);
  });
});

describe('addresses', () => {
  it('supports multiple addresses per customer', async () => {
    const branch = await createBranch();
    const me = await createCustomerWithLogin(branch.id);
    const base = `/api/v1/customers/${me.customer.id}/addresses`;

    const home = await request(app).post(base).set(auth(me.user)).send(homeAddress);
    const office = await request(app).post(base).set(auth(me.user)).send({ ...homeAddress, label: 'Office', line1: '1 Tech Park', country: 'in' });
    expect(home.status).toBe(201);
    expect(office.status).toBe(201);
    expect(office.body.data.country).toBe('IN');

    const list = await request(app).get(base).set(auth(me.user));
    expect(list.body.data.map((a: { label: string }) => a.label)).toEqual(['Home', 'Office']);

    const detail = await request(app).get(`/api/v1/customers/${me.customer.id}`).set(auth(me.user));
    expect(detail.body.data.summary.activeAddresses).toBe(2);
  });

  it('does not let a customer add or read addresses of another customer', async () => {
    const branch = await createBranch();
    const me = await createCustomerWithLogin(branch.id);
    const victim = await createCustomerWithLogin(branch.id);
    const victimAddress = await createAddress(victim.customer.id);

    expect((await request(app).post(`/api/v1/customers/${victim.customer.id}/addresses`).set(auth(me.user)).send(homeAddress)).status).toBe(404);
    // Correct own customer id, but someone else's address id:
    expect((await request(app).get(`/api/v1/customers/${me.customer.id}/addresses/${victimAddress.id}`).set(auth(me.user))).status).toBe(404);
    expect((await request(app).delete(`/api/v1/customers/${me.customer.id}/addresses/${victimAddress.id}`).set(auth(me.user))).status).toBe(404);
    expect(await prisma.address.count({ where: { id: victimAddress.id } })).toBe(1);
  });

  it('lets an unused address be edited freely and hard-deleted', async () => {
    const ba = await createUser(Role.BRANCH_ADMIN);
    const customer = await createCustomer(ba.branchId!);
    const address = await createAddress(customer.id);
    const url = `/api/v1/customers/${customer.id}/addresses/${address.id}`;

    const edit = await request(app).patch(url).set(auth(ba)).send({ line1: '99 New Street', postalCode: '560002' });
    expect(edit.status).toBe(200);
    expect(edit.body.data).toMatchObject({ line1: '99 New Street', postalCode: '560002' });

    const del = await request(app).delete(url).set(auth(ba));
    expect(del.body.data).toEqual({ id: address.id, result: 'deleted' });
    expect(await prisma.address.count({ where: { id: address.id } })).toBe(0);
  });

  it('freezes the location of an address used by a subscription, but allows relabelling', async () => {
    const ba = await createUser(Role.BRANCH_ADMIN);
    const customer = await createCustomer(ba.branchId!);
    const address = await createAddress(customer.id);
    await createSubscription(customer.id, address.id, 'CANCELLED');
    const url = `/api/v1/customers/${customer.id}/addresses/${address.id}`;

    const move = await request(app).patch(url).set(auth(ba)).send({ line1: 'Somewhere else' });
    expect(move.status).toBe(409);
    expect(move.body.error.details).toEqual({ fields: ['line1'] });

    expect((await request(app).patch(url).set(auth(ba)).send({ label: 'Old flat' })).status).toBe(200);
  });

  it('archives (not deletes) an address that only has ended subscriptions', async () => {
    const branch = await createBranch();
    const me = await createCustomerWithLogin(branch.id);
    const address = await createAddress(me.customer.id);
    await createSubscription(me.customer.id, address.id, 'CANCELLED');
    const base = `/api/v1/customers/${me.customer.id}/addresses`;

    const del = await request(app).delete(`${base}/${address.id}`).set(auth(me.user));
    expect(del.status).toBe(200);
    expect(del.body.data.result).toBe('archived');

    expect((await request(app).get(base).set(auth(me.user))).body.data).toEqual([]);
    const withArchived = await request(app).get(`${base}?includeArchived=true`).set(auth(me.user));
    expect(withArchived.body.data).toHaveLength(1);
    expect(withArchived.body.data[0].archivedAt).not.toBeNull();

    // Archived addresses are read-only, and archiving again is a harmless no-op.
    expect((await request(app).patch(`${base}/${address.id}`).set(auth(me.user)).send({ label: 'x' })).status).toBe(409);
    expect((await request(app).delete(`${base}/${address.id}`).set(auth(me.user))).body.data.result).toBe('archived');
    expect(await prisma.auditLog.count({ where: { action: 'address.archived', entityId: address.id } })).toBe(1);
  });

  it('refuses to remove an address with a pending or active subscription (409)', async () => {
    const ba = await createUser(Role.BRANCH_ADMIN);
    const customer = await createCustomer(ba.branchId!);
    const address = await createAddress(customer.id);
    await createSubscription(customer.id, address.id, 'PENDING');

    const res = await request(app).delete(`/api/v1/customers/${customer.id}/addresses/${address.id}`).set(auth(ba));
    expect(res.status).toBe(409);
    expect(res.body.error.details).toEqual({ liveSubscriptions: 1 });
    expect((await prisma.address.findUniqueOrThrow({ where: { id: address.id } })).archivedAt).toBeNull();
  });

  it.each([
    ['missing line1', { ...homeAddress, line1: undefined }, 'line1'],
    ['bad postal code', { ...homeAddress, postalCode: '!' }, 'postalCode'],
    ['bad country', { ...homeAddress, country: 'India' }, 'country'],
  ])('validates address input: %s', async (_label, body, field) => {
    const branch = await createBranch();
    const me = await createCustomerWithLogin(branch.id);
    const res = await request(app).post(`/api/v1/customers/${me.customer.id}/addresses`).set(auth(me.user)).send(body);
    expect(res.status).toBe(400);
    expect(res.body.error.details.map((d: { path: string }) => d.path)).toContain(field);
  });
});

import { Role } from '@prisma/client';
import { prisma } from '../../src/lib/prisma';
import { hashPassword } from '../../src/lib/password';
import { signAccessToken } from '../../src/lib/jwt';

/** Empties every application table (keeps the migrations table). */
export async function resetDatabase(): Promise<void> {
  const rows = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (rows.length === 0) return;
  const list = rows.map((r) => `"public"."${r.tablename}"`).join(', ');
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
}

let counter = 0;

export async function createBranch(code = `BR${++counter}`) {
  return prisma.branch.create({ data: { code, name: `Branch ${code}` } });
}

/** Creates a user with a valid role/branch combination (see users_branch_by_role_chk). */
export async function createUser(
  role: Role,
  opts: { branchId?: string; isActive?: boolean; password?: string } = {},
) {
  const needsBranch = role === Role.BRANCH_ADMIN || role === Role.FIELD_ENGINEER;
  const branchId = needsBranch ? (opts.branchId ?? (await createBranch()).id) : null;
  return prisma.user.create({
    data: {
      email: `user${++counter}@test.local`,
      passwordHash: await hashPassword(opts.password ?? 'Password123!'),
      fullName: `Test ${role}`,
      role,
      branchId,
      isActive: opts.isActive ?? true,
    },
  });
}

/** A customer in the given branch, optionally linked to a CUSTOMER login. */
export async function createCustomer(branchId: string, opts: { userId?: string } = {}) {
  const n = ++counter;
  return prisma.customer.create({
    data: { branchId, fullName: `Customer ${n}`, email: `customer${n}@test.local`, userId: opts.userId ?? null },
  });
}

/** A customer with a login (returns both, so tests can act as that customer). */
export async function createCustomerWithLogin(branchId: string) {
  const user = await createUser(Role.CUSTOMER);
  const customer = await createCustomer(branchId, { userId: user.id });
  return { user, customer };
}

export async function createAddress(customerId: string) {
  const n = ++counter;
  return prisma.address.create({
    data: { customerId, label: `Address ${n}`, line1: `${n} Test Street`, city: 'Bengaluru', state: 'KA', postalCode: '560001' },
  });
}

/** An active service with one active plan (price in paise). */
export async function createPlan(opts: { priceMinor?: number; serviceId?: string } = {}) {
  const n = ++counter;
  const serviceId = opts.serviceId ?? (await prisma.service.create({ data: { code: `SVC${n}`, name: `Service ${n}` } })).id;
  return prisma.plan.create({
    data: {
      serviceId,
      code: `PLAN${n}`,
      name: `Plan ${n}`,
      priceMinor: opts.priceMinor ?? 600000,
      durationMonths: 12,
      terms: `Terms for plan ${n}`,
    },
  });
}

/** Service + plan + subscription (with snapshot) at the given address. */
export async function createSubscription(
  customerId: string,
  addressId: string,
  status: 'PENDING' | 'CANCELLED' = 'PENDING',
) {
  const n = ++counter;
  const service = await prisma.service.create({ data: { code: `SVC${n}`, name: `Service ${n}` } });
  const plan = await prisma.plan.create({
    data: { serviceId: service.id, code: `PLAN${n}`, name: `Plan ${n}`, priceMinor: 100000, durationMonths: 12, terms: 'Standard terms' },
  });
  return prisma.subscription.create({
    data: {
      customerId,
      addressId,
      planId: plan.id,
      serviceId: service.id,
      status,
      cancelledAt: status === 'CANCELLED' ? new Date() : null,
      planNameSnapshot: plan.name,
      serviceNameSnapshot: service.name,
      priceMinorSnapshot: plan.priceMinor,
      currencySnapshot: plan.currency,
      durationMonthsSnapshot: plan.durationMonths,
      termsSnapshot: plan.terms,
    },
  });
}

/**
 * Builds customer → address → service → plan → subscription → installation job
 * and assigns the job to the given engineer (status ASSIGNED).
 */
export async function createAssignedJob(engineer: { id: string; branchId: string | null }) {
  const customer = await createCustomer(engineer.branchId!);
  const address = await createAddress(customer.id);
  const subscription = await createSubscription(customer.id, address.id);
  return prisma.installationJob.create({
    data: { subscriptionId: subscription.id, status: 'ASSIGNED', assignedEngineerId: engineer.id, version: 2 },
  });
}

export function tokenFor(user: { id: string; role: Role }): string {
  return signAccessToken({ sub: user.id, role: user.role });
}

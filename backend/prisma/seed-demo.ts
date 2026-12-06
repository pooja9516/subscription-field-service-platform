/**
 * Optional demo data, so a reviewer can try every role without first building
 * the catalogue and staff by hand:
 *   npm run db:seed:demo
 * Creates one branch, two services with three plans, a Branch Admin, a Field
 * Engineer and a Customer with two addresses. No subscriptions: buying, paying
 * and installing is the flow to try.
 *
 * All three demo logins use SEED_DEMO_PASSWORD (nothing is hard-coded).
 * Idempotent: existing records (matched by code or email) are left unchanged.
 * Never run this against a production database.
 */
import { PrismaClient, Role } from '@prisma/client';
import bcrypt from 'bcryptjs';

export const DEMO_EMAILS = {
  branchAdmin: 'branch.admin@demo.example.com',
  engineer: 'engineer@demo.example.com',
  customer: 'customer@demo.example.com',
} as const;

const BRANCH = { code: 'BLR', name: 'Bengaluru' };

const SERVICES = [
  { code: 'FIBRE', name: 'Fibre Internet', description: 'Home broadband with router installation' },
  { code: 'WATER', name: 'Water Purifier', description: 'RO purifier with installation and filter service' },
];

const PLANS = [
  { serviceCode: 'FIBRE', code: 'FIBRE-100-12M', name: '100 Mbps, 12 months', priceMinor: 600_000, durationMonths: 12, terms: '100 Mbps unlimited data for 12 months. Router included. Paid upfront.' },
  { serviceCode: 'FIBRE', code: 'FIBRE-300-6M', name: '300 Mbps, 6 months', priceMinor: 450_000, durationMonths: 6, terms: '300 Mbps unlimited data for 6 months. Router included. Paid upfront.' },
  { serviceCode: 'WATER', code: 'WATER-RO-12M', name: 'RO purifier, 12 months', priceMinor: 480_000, durationMonths: 12, terms: 'Purifier rental for 12 months with two filter changes. Paid upfront.' },
];

const ADDRESSES = [
  { label: 'Home', line1: '12 MG Road', line2: 'Flat 4B', city: 'Bengaluru', state: 'Karnataka', postalCode: '560001' },
  { label: 'Office', line1: '80 Residency Road', city: 'Bengaluru', state: 'Karnataka', postalCode: '560025' },
];

export interface DemoSeedOptions {
  password: string;
  bcryptRounds?: number;
}

export function assertDemoPassword(password: string): void {
  if (password.length < 12 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    throw new Error('SEED_DEMO_PASSWORD must be at least 12 characters with a letter and a number');
  }
}

export async function seedDemoData(prisma: PrismaClient, opts: DemoSeedOptions): Promise<{ created: string[] }> {
  assertDemoPassword(opts.password);
  const passwordHash = await bcrypt.hash(opts.password, opts.bcryptRounds ?? 12);
  const created: string[] = [];

  await prisma.$transaction(async (tx) => {
    let branch = await tx.branch.findUnique({ where: { code: BRANCH.code } });
    if (!branch) {
      branch = await tx.branch.create({ data: BRANCH });
      created.push(`branch ${BRANCH.code}`);
    }

    const serviceIds = new Map<string, string>();
    for (const s of SERVICES) {
      let service = await tx.service.findUnique({ where: { code: s.code } });
      if (!service) {
        service = await tx.service.create({ data: s });
        created.push(`service ${s.code}`);
      }
      serviceIds.set(s.code, service.id);
    }

    for (const { serviceCode, ...p } of PLANS) {
      if (await tx.plan.findUnique({ where: { code: p.code } })) continue;
      await tx.plan.create({ data: { ...p, serviceId: serviceIds.get(serviceCode)! } });
      created.push(`plan ${p.code}`);
    }

    const staff = [
      { email: DEMO_EMAILS.branchAdmin, fullName: 'Demo Branch Admin', role: Role.BRANCH_ADMIN },
      { email: DEMO_EMAILS.engineer, fullName: 'Demo Field Engineer', role: Role.FIELD_ENGINEER },
    ];
    for (const s of staff) {
      if (await tx.user.findUnique({ where: { email: s.email } })) continue;
      await tx.user.create({ data: { ...s, passwordHash, branchId: branch.id } });
      created.push(`user ${s.email}`);
    }

    if (!(await tx.user.findUnique({ where: { email: DEMO_EMAILS.customer } }))) {
      await tx.user.create({
        data: {
          email: DEMO_EMAILS.customer,
          fullName: 'Demo Customer',
          passwordHash,
          role: Role.CUSTOMER,
          customer: {
            create: {
              branchId: branch.id,
              fullName: 'Demo Customer',
              email: DEMO_EMAILS.customer,
              phone: '+91 98450 00000',
              addresses: { create: ADDRESSES },
            },
          },
        },
      });
      created.push(`user ${DEMO_EMAILS.customer} with ${ADDRESSES.length} addresses`);
    }

    if (created.length > 0) {
      await tx.auditLog.create({
        data: { action: 'demo.seeded', entityType: 'branch', entityId: branch.id, branchId: branch.id, metadata: { created } },
      });
    }
  });

  return { created };
}

async function main(): Promise<void> {
  const { SEED_DEMO_PASSWORD, NODE_ENV } = process.env;
  if (NODE_ENV === 'production') throw new Error('Refusing to load demo data with NODE_ENV=production');
  if (!SEED_DEMO_PASSWORD) throw new Error('Set SEED_DEMO_PASSWORD (see .env.example)');
  const prisma = new PrismaClient();
  try {
    const { created } = await seedDemoData(prisma, { password: SEED_DEMO_PASSWORD });
    console.log(created.length > 0 ? `Demo data created: ${created.join(', ')}.` : 'Demo data already present; nothing changed.');
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  if (require('node:fs').existsSync('.env')) process.loadEnvFile('.env');
  main().catch((err: Error) => {
    console.error(`Demo seed failed: ${err.message}`);
    process.exit(1);
  });
}

/**
 * Bootstrap: creates the first Super Admin so someone can log in to a fresh system.
 *   npm run db:seed
 * Credentials come from SEED_SUPER_ADMIN_* environment variables; nothing is hard-coded.
 * Idempotent: running it again does not create a duplicate or change an existing user.
 */
import { PrismaClient, Role } from '@prisma/client';
import bcrypt from 'bcryptjs';

export interface SeedOptions {
  email: string;
  password: string;
  fullName: string;
  bcryptRounds?: number;
}

export async function seedSuperAdmin(
  prisma: PrismaClient,
  opts: SeedOptions,
): Promise<{ created: boolean; userId: string }> {
  const email = opts.email.trim().toLowerCase();
  if (opts.password.length < 12) throw new Error('SEED_SUPER_ADMIN_PASSWORD must be at least 12 characters');

  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) return { created: false, userId: existing.id };

  const user = await prisma.$transaction(async (tx) => {
    const created = await tx.user.create({
      data: {
        email,
        passwordHash: await bcrypt.hash(opts.password, opts.bcryptRounds ?? 12),
        fullName: opts.fullName,
        role: Role.SUPER_ADMIN,
      },
      select: { id: true },
    });
    await tx.auditLog.create({
      data: { action: 'user.seeded', entityType: 'user', entityId: created.id, metadata: { role: 'SUPER_ADMIN' } },
    });
    return created;
  });
  return { created: true, userId: user.id };
}

async function main(): Promise<void> {
  const { SEED_SUPER_ADMIN_EMAIL, SEED_SUPER_ADMIN_PASSWORD, SEED_SUPER_ADMIN_NAME } = process.env;
  if (!SEED_SUPER_ADMIN_EMAIL || !SEED_SUPER_ADMIN_PASSWORD) {
    throw new Error('Set SEED_SUPER_ADMIN_EMAIL and SEED_SUPER_ADMIN_PASSWORD (see .env.example)');
  }
  const prisma = new PrismaClient();
  try {
    const result = await seedSuperAdmin(prisma, {
      email: SEED_SUPER_ADMIN_EMAIL,
      password: SEED_SUPER_ADMIN_PASSWORD,
      fullName: SEED_SUPER_ADMIN_NAME ?? 'Platform Administrator',
    });
    console.log(result.created ? 'Super admin created.' : 'Super admin already exists; nothing changed.');
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  if (require('node:fs').existsSync('.env')) process.loadEnvFile('.env');
  main().catch((err: Error) => {
    console.error(`Seed failed: ${err.message}`);
    process.exit(1);
  });
}

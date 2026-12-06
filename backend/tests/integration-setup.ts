import { prisma } from '../src/lib/prisma';

// Close the connection pool after each integration test file so Jest exits cleanly.
afterAll(async () => {
  await prisma.$disconnect();
});

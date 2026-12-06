import { execSync } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

/**
 * Integration-test database.
 *  - If TEST_DATABASE_URL is set (CI, Docker), use that database.
 *  - Otherwise start a temporary embedded PostgreSQL that is deleted afterwards,
 *    so the tests run on a machine without a PostgreSQL install.
 * In both cases the real migrations are applied with `prisma migrate deploy`.
 */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

export default async function globalSetup(): Promise<void> {
  let url = process.env.TEST_DATABASE_URL;

  if (!url) {
    // embedded-postgres is ESM-only, hence the dynamic import.
    const { default: EmbeddedPostgres } = await import('embedded-postgres');
    const port = await freePort();
    const password = 'test_only_pw';
    const pg = new EmbeddedPostgres({
      databaseDir: path.join(os.tmpdir(), `fsm-test-pg-${process.pid}-${Date.now()}`),
      user: 'postgres',
      password,
      port,
      persistent: false,
      onLog: () => {},
      onError: () => {},
    });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('fsm_test');
    (globalThis as Record<string, unknown>).__EMBEDDED_PG__ = pg;
    url = `postgresql://postgres:${password}@localhost:${port}/fsm_test`;
  }

  execSync('npx prisma migrate deploy', {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
  });

  // Test workers are started after this and inherit the variable.
  process.env.DATABASE_URL = url;
}

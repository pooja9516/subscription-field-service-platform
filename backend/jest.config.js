/**
 * Two Jest projects:
 *  - unit:        pure logic, no database (fast; run with `npm run test:unit`)
 *  - integration: real PostgreSQL. Uses TEST_DATABASE_URL when provided (CI / Docker);
 *                 otherwise starts a temporary embedded PostgreSQL for the run.
 * @type {import('jest').Config}
 */
const shared = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  setupFiles: ['<rootDir>/tests/setup-env.ts'],
  clearMocks: true,
};

module.exports = {
  projects: [
    {
      ...shared,
      displayName: 'unit',
      testMatch: ['<rootDir>/tests/unit/**/*.test.ts'],
    },
    {
      ...shared,
      displayName: 'integration',
      testMatch: ['<rootDir>/tests/integration/**/*.test.ts'],
      setupFilesAfterEnv: ['<rootDir>/tests/integration-setup.ts'],
      globalSetup: '<rootDir>/tests/global-setup.ts',
      globalTeardown: '<rootDir>/tests/global-teardown.ts',
    },
  ],
  collectCoverageFrom: ['src/**/*.ts', '!src/server.ts'],
};

// Runs in every test worker before any test file is loaded, so `src/config/env`
// sees a complete configuration. DATABASE_URL is provided by global-setup for
// integration tests; unit tests get a placeholder (they never connect).
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET ??= 'test-only-secret-that-is-at-least-32-characters-long';
process.env.BCRYPT_ROUNDS ??= '4'; // fast hashing in tests
process.env.PAYMENT_WEBHOOK_SECRET ??= 'test-only-webhook-secret-at-least-32-chars';
process.env.ENABLE_PAYMENT_SIMULATOR = 'true';
process.env.LOG_LEVEL = 'silent';
process.env.DATABASE_URL ??= 'postgresql://unit:unit@localhost:5432/unit_tests_do_not_connect';

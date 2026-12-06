import { loadEnv } from '../../src/config/env';

const valid = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  JWT_SECRET: 'x'.repeat(32),
  PAYMENT_WEBHOOK_SECRET: 'w'.repeat(32),
};

describe('loadEnv', () => {
  it('applies safe defaults for optional variables', () => {
    const env = loadEnv(valid);
    expect(env.NODE_ENV).toBe('development');
    expect(env.PORT).toBe(4000);
    expect(env.JWT_EXPIRES_IN_SECONDS).toBe(900);
    expect(env.BCRYPT_ROUNDS).toBe(12);
    expect(env.CORS_ORIGINS).toEqual(['http://localhost:5173']);
  });

  it('coerces numbers and splits CORS origins', () => {
    const env = loadEnv({ ...valid, PORT: '8080', CORS_ORIGINS: 'https://a.com, https://b.com' });
    expect(env.PORT).toBe(8080);
    expect(env.CORS_ORIGINS).toEqual(['https://a.com', 'https://b.com']);
  });

  it('rejects a short JWT secret', () => {
    expect(() => loadEnv({ ...valid, JWT_SECRET: 'short' })).toThrow(/JWT_SECRET: must be at least 32/);
  });

  it('rejects a missing or non-postgres DATABASE_URL', () => {
    expect(() => loadEnv({ JWT_SECRET: valid.JWT_SECRET, PAYMENT_WEBHOOK_SECRET: valid.PAYMENT_WEBHOOK_SECRET })).toThrow(/DATABASE_URL/);
    expect(() => loadEnv({ ...valid, DATABASE_URL: 'mysql://x' })).toThrow(/postgresql/);
  });

  it('never includes secret values in the error message', () => {
    const secret = 'super-secret-but-too-short';
    try {
      loadEnv({ ...valid, JWT_SECRET: secret });
      throw new Error('expected loadEnv to throw');
    } catch (e) {
      expect((e as Error).message).not.toContain(secret);
    }
  });
});

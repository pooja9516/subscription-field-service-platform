import fs from 'node:fs';
import { z } from 'zod';

/**
 * All configuration comes from environment variables and is validated once at
 * startup. A missing or invalid variable stops the process immediately with a
 * clear message, instead of failing later in the middle of a request.
 */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z
    .string()
    .refine((v) => /^postgres(ql)?:\/\//.test(v), 'must be a postgresql:// connection string'),
  JWT_SECRET: z.string().min(32, 'must be at least 32 characters'),
  JWT_EXPIRES_IN_SECONDS: z.coerce.number().int().positive().default(900),
  JWT_ISSUER: z.string().min(1).default('field-service-api'),
  JWT_AUDIENCE: z.string().min(1).default('field-service-app'),
  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(12),
  /** Login attempts allowed per IP + email within the window. */
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),
  AUTH_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().positive().default(900),
  /** Number of reverse proxies in front of the API (0 = none). Needed for the real client IP. */
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:5173')
    .transform((v) =>
      v
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
    ),
  /** Which PaymentProvider implementation to use. Only the mock exists today. */
  PAYMENT_PROVIDER: z.enum(['mock']).default('mock'),
  /** Shared secret used to verify webhook signatures (HMAC-SHA256). */
  PAYMENT_WEBHOOK_SECRET: z.string().min(32, 'must be at least 32 characters'),
  /** Max age of a webhook's signed timestamp: replay protection. */
  PAYMENT_WEBHOOK_TOLERANCE_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
  /** Enables the demo endpoint that makes the mock provider send webhooks. Keep false in production. */
  ENABLE_PAYMENT_SIMULATOR: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /** Where the simulator delivers webhooks. Defaults to this API on the loopback interface. */
  MOCK_PROVIDER_WEBHOOK_URL: z.url().optional(),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
});

export type Env = z.infer<typeof envSchema>;

/** Parses a set of variables; exported separately so it can be unit-tested. */
export function loadEnv(source: NodeJS.ProcessEnv): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    // Report variable names and problems only, never the values (they may be secrets).
    const problems = result.error.issues
      .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  return result.data;
}

// Local development convenience: read backend/.env if present (Node >= 20.12).
// In Docker/CI the variables are provided by the environment instead.
if (process.env.NODE_ENV !== 'test' && fs.existsSync('.env')) {
  process.loadEnvFile('.env');
}

export const env: Env = loadEnv(process.env);

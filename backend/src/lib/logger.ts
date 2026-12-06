import pino from 'pino';
import { env } from '../config/env';

/**
 * Structured JSON logger. Sensitive fields are redacted wherever they appear,
 * so a careless `logger.info({ body })` cannot leak a password or token.
 */
export const logger = pino({
  level: env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL,
  base: { service: 'field-service-api' },
  redact: {
    paths: [
      'password',
      'passwordHash',
      'token',
      'accessToken',
      '*.password',
      '*.passwordHash',
      '*.token',
      '*.accessToken',
      'req.headers.authorization',
      'req.headers.cookie',
      'headers.authorization',
      'headers["x-webhook-signature"]',
    ],
    censor: '[REDACTED]',
  },
  // Human-readable output for local development only (pino-pretty is a dev dependency).
  ...(env.NODE_ENV === 'development'
    ? { transport: { target: 'pino-pretty', options: { translateTime: 'SYS:HH:MM:ss' } } }
    : {}),
});

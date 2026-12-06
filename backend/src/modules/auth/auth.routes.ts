import { Router } from 'express';
import { env } from '../../config/env';
import { authenticate } from '../../middleware/authenticate';
import { validate } from '../../middleware/validate';
import { createRateLimiter } from '../../lib/rate-limit';
import * as controller from './auth.controller';
import { changePasswordBody, loginBody, registerBody } from './auth.schemas';

/**
 * Brute-force protection: counts attempts per client IP + email, so one attacker
 * cannot guess a password, and one victim cannot be locked out by attempts
 * from other IPs.
 */
export const loginRateLimiter = createRateLimiter({
  windowMs: env.AUTH_RATE_LIMIT_WINDOW_SECONDS * 1000,
  max: env.AUTH_RATE_LIMIT_MAX,
  key: (req) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    return `${req.ip}|${email}`;
  },
});

export const authRouter = Router();

authRouter.post('/register', validate({ body: registerBody }), controller.register);
authRouter.post('/login', loginRateLimiter, validate({ body: loginBody }), controller.login);
authRouter.get('/me', authenticate, controller.me);
authRouter.post('/change-password', authenticate, validate({ body: changePasswordBody }), controller.changePassword);

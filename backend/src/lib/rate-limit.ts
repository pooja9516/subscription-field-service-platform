import type { Request, RequestHandler } from 'express';
import { TooManyRequestsError } from './errors';

interface Options {
  windowMs: number;
  max: number;
  key: (req: Request) => string;
}

export type RateLimiter = RequestHandler & { reset: () => void };

/**
 * Fixed-window, in-memory rate limiter (used for login brute-force protection).
 *
 * Limitation: counters live in this process. With several API instances each
 * keeps its own counters; a shared store (e.g. Redis) would be needed for a
 * global limit. Documented in README "Known limitations".
 */
export function createRateLimiter({ windowMs, max, key }: Options): RateLimiter {
  const hits = new Map<string, { count: number; resetAt: number }>();

  const limiter = ((req, res, next) => {
    const now = Date.now();
    // Opportunistic cleanup so the map cannot grow without bound.
    if (hits.size > 10_000) {
      for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
    }

    const k = key(req);
    let entry = hits.get(k);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(k, entry);
    }
    entry.count += 1;

    if (entry.count > max) {
      res.setHeader('Retry-After', Math.ceil((entry.resetAt - now) / 1000));
      throw new TooManyRequestsError('Too many login attempts, please try again later');
    }
    next();
  }) as RateLimiter;

  limiter.reset = () => hits.clear();
  return limiter;
}

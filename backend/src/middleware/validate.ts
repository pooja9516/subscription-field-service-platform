import type { RequestHandler } from 'express';
import type { ZodType } from 'zod';
import { ValidationError, type ErrorDetail } from '../lib/errors';

interface Schemas {
  body?: ZodType;
  query?: ZodType;
  params?: ZodType;
}

/**
 * Validates request parts against Zod schemas. On success the parsed values
 * (with coercions applied and unknown fields stripped) replace the raw ones,
 * so controllers only ever see validated data. All problems are reported at once.
 */
export function validate(schemas: Schemas): RequestHandler {
  return (req, _res, next) => {
    const details: ErrorDetail[] = [];
    const parsed: Partial<Record<keyof Schemas, unknown>> = {};

    for (const location of ['params', 'query', 'body'] as const) {
      const schema = schemas[location];
      if (!schema) continue;
      const result = schema.safeParse(req[location] ?? {});
      if (result.success) {
        parsed[location] = result.data;
      } else {
        for (const issue of result.error.issues) {
          details.push({ location, path: issue.path.join('.'), message: issue.message });
        }
      }
    }

    if (details.length > 0) throw new ValidationError(details);

    if (schemas.body) req.body = parsed.body;
    if (schemas.params) req.params = parsed.params as typeof req.params;
    // In Express 5 `req.query` is a getter, so it is redefined rather than assigned.
    if (schemas.query) {
      Object.defineProperty(req, 'query', { value: parsed.query, writable: true, configurable: true });
    }
    next();
  };
}

import type { Request, Response } from 'express';

export interface PageMeta {
  page: number;
  pageSize: number;
  total: number;
}

export function sendData<T>(res: Response, data: T, status = 200, meta?: PageMeta): void {
  res.status(status).json(meta ? { data, meta } : { data });
}

/**
 * The query string after validate({ query }) has parsed it. Express types
 * req.query as raw strings, so the parsed type is restored here, in one place.
 * Only use it on routes that validate their query.
 */
export function validatedQuery<T>(req: Request): T {
  return req.query as unknown as T;
}

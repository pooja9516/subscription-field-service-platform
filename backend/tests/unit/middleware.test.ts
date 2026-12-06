import express, { type RequestHandler } from 'express';
import request from 'supertest';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { validate } from '../../src/middleware/validate';
import { requireRole } from '../../src/middleware/authorize';
import { requestId } from '../../src/middleware/request-id';
import { errorHandler, notFound } from '../../src/middleware/error-handler';
import { ConflictError } from '../../src/lib/errors';
import type { AuthUser } from '../../src/types/express';

/** Minimal app wired with the real middleware, for testing them in isolation. */
function buildApp(register: (app: express.Express) => void) {
  const app = express();
  app.use(requestId);
  app.use(express.json({ limit: '1kb' }));
  register(app);
  app.use(notFound);
  app.use(errorHandler);
  return app;
}

const asUser = (user: AuthUser): RequestHandler => (req, _res, next) => {
  req.user = user;
  next();
};

describe('validate middleware', () => {
  const app = buildApp((a) => {
    a.post(
      '/items/:id',
      validate({
        params: z.object({ id: z.uuid() }),
        query: z.object({ page: z.coerce.number().int().min(1).default(1) }),
        body: z.object({ name: z.string().min(2), qty: z.number().int().positive() }),
      }),
      (req, res) => res.json({ params: req.params, query: req.query, body: req.body }),
    );
  });
  const id = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';

  it('passes parsed values through, coercing query and stripping unknown fields', async () => {
    const res = await request(app).post(`/items/${id}?page=3`).send({ name: 'Router', qty: 2, isAdmin: true });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ params: { id }, query: { page: 3 }, body: { name: 'Router', qty: 2 } });
  });

  it('reports every invalid field with its location in one 400 response', async () => {
    const res = await request(app).post('/items/not-a-uuid?page=0').send({ name: 'R' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    const locations = res.body.error.details.map((d: { location: string; path: string }) => `${d.location}.${d.path}`);
    expect(locations).toEqual(expect.arrayContaining(['params.id', 'query.page', 'body.name', 'body.qty']));
    expect(res.body.error.requestId).toEqual(expect.any(String));
  });
});

describe('requireRole middleware', () => {
  const branchAdmin: AuthUser = { id: 'u1', role: 'BRANCH_ADMIN', branchId: 'b1' };
  const customer: AuthUser = { id: 'u2', role: 'CUSTOMER', branchId: null };

  it('allows a permitted role', async () => {
    const app = buildApp((a) => a.get('/x', asUser(branchAdmin), requireRole('SUPER_ADMIN', 'BRANCH_ADMIN'), (_q, r) => r.json({ ok: true })));
    expect((await request(app).get('/x')).status).toBe(200);
  });

  it('returns 403 for an authenticated user with the wrong role', async () => {
    const app = buildApp((a) => a.get('/x', asUser(customer), requireRole('SUPER_ADMIN', 'BRANCH_ADMIN'), (_q, r) => r.json({ ok: true })));
    const res = await request(app).get('/x');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('returns 401 if authentication did not run', async () => {
    const app = buildApp((a) => a.get('/x', requireRole('SUPER_ADMIN'), (_q, r) => r.json({ ok: true })));
    expect((await request(app).get('/x')).status).toBe(401);
  });
});

describe('error handler', () => {
  const app = buildApp((a) => {
    a.get('/conflict', () => { throw new ConflictError('Job was changed by someone else', { currentVersion: 4 }); });
    a.get('/async-bug', async () => { throw new Error('secret internal detail: db password is hunter2'); });
    a.get('/p2002', () => {
      throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' });
    });
    a.post('/echo', (req, res) => res.json(req.body));
  });

  it('maps AppError subclasses to their status, code and details', async () => {
    const res = await request(app).get('/conflict');
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'CONFLICT', message: 'Job was changed by someone else', details: { currentVersion: 4 } });
  });

  it('hides internals of unexpected (async) errors behind a generic 500', async () => {
    const res = await request(app).get('/async-bug');
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(res.body)).not.toContain('hunter2');
    expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
  });

  it('maps an untranslated unique violation (P2002) to 409', async () => {
    const res = await request(app).get('/p2002');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
  });

  it('returns 400 for malformed JSON and 413 for an oversized body', async () => {
    const bad = await request(app).post('/echo').set('Content-Type', 'application/json').send('{"a":');
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('BAD_REQUEST');

    const big = await request(app).post('/echo').send({ blob: 'x'.repeat(2048) });
    expect(big.status).toBe(413);
    expect(big.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('returns 404 in the standard format for unknown routes', async () => {
    const res = await request(app).get('/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});

describe('request id', () => {
  const app = buildApp((a) => a.get('/x', (req, res) => res.json({ id: req.id })));

  it('reuses a safe incoming X-Request-Id', async () => {
    const res = await request(app).get('/x').set('X-Request-Id', 'lb-abc_123');
    expect(res.headers['x-request-id']).toBe('lb-abc_123');
    expect(res.body.id).toBe('lb-abc_123');
  });

  it('replaces an unsafe incoming id (log-injection attempt)', async () => {
    const res = await request(app).get('/x').set('X-Request-Id', 'evil\tid with spaces');
    expect(res.headers['x-request-id']).not.toContain('evil');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

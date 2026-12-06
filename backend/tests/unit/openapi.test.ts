import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import SwaggerParser from '@apidevtools/swagger-parser';
import type { OpenAPIV3_1 } from 'openapi-types';
import { buildOpenApiDocument } from '../../src/docs/openapi';
import { createApp } from '../../src/app';

const SRC = join(__dirname, '../../src');
const doc = buildOpenApiDocument();

/**
 * Finds every route registered in the source: "<name>Router.<method>('<path>'"
 * in *.routes.ts, combined with where each router is mounted (routes.ts / app.ts).
 * Returned as "METHOD /openapi/{style}/path".
 */
function routesInCode(): Set<string> {
  const mounts = new Map<string, string>();
  for (const [file, prefix] of [['routes.ts', ''], ['app.ts', '/api/v1']] as const) {
    const text = readFileSync(join(SRC, file), 'utf8');
    for (const m of text.matchAll(/\.use\(\s*'([^']+)'\s*,\s*(\w+Router)\s*\)/g)) {
      mounts.set(m[2]!, file === 'app.ts' ? m[1]!.replace(prefix, '') : m[1]!);
    }
  }
  const found = new Set<string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.routes.ts')) {
        const text = readFileSync(full, 'utf8');
        for (const m of text.matchAll(/(\w+Router)\.(get|post|patch|put|delete)\(\s*'([^']*)'/g)) {
          const mount = mounts.get(m[1]!);
          if (mount === undefined) throw new Error(`${m[1]} in ${entry.name} is not mounted anywhere`);
          const path = `${mount}${m[3] === '/' ? '' : m[3]}`.replace(/:(\w+)/g, '{$1}');
          found.add(`${m[2]!.toUpperCase()} ${path}`);
        }
      }
    }
  };
  walk(join(SRC, 'modules'));
  return found;
}

function routesInSpec(): Set<string> {
  const found = new Set<string>();
  for (const [path, item] of Object.entries(doc.paths ?? {})) {
    for (const method of ['get', 'post', 'patch', 'put', 'delete'] as const) {
      if (item?.[method]) found.add(`${method.toUpperCase()} ${path}`);
    }
  }
  return found;
}

describe('OpenAPI document', () => {
  it('is a valid OpenAPI 3.1 document (all $refs resolve)', async () => {
    await expect(SwaggerParser.validate(structuredClone(doc) as OpenAPIV3_1.Document)).resolves.toBeDefined();
  });

  it('documents every route in the code, and only routes that exist', () => {
    const code = routesInCode();
    const spec = routesInSpec();
    expect(code.size).toBeGreaterThan(50); // sanity: the scanner found the routes
    expect([...code].filter((r) => !spec.has(r)).sort()).toEqual([]); // undocumented routes
    expect([...spec].filter((r) => !code.has(r)).sort()).toEqual([]); // documented but missing
  });

  it('generates request schemas from the Zod validators (example: engineer status update)', () => {
    const op = doc.paths!['/installation-jobs/{id}/updates']!.post!;
    const schema = (op.requestBody as OpenAPIV3_1.RequestBodyObject).content['application/json']!.schema as OpenAPIV3_1.SchemaObject;
    expect(schema.required).toEqual(expect.arrayContaining(['idempotencyKey', 'baseVersion', 'toStatus', 'clientRecordedAt']));
    expect((schema.properties!.toStatus as OpenAPIV3_1.SchemaObject).enum).toEqual(['IN_PROGRESS', 'COMPLETED', 'FAILED']);
    expect(schema.additionalProperties).toBe(false); // .strict() is reflected
    expect(op.parameters).toEqual([expect.objectContaining({ name: 'id', in: 'path', required: true })]);
  });

  it('marks public endpoints as needing no token and documents the webhook signature', () => {
    expect(doc.paths!['/auth/login']!.post!.security).toEqual([]);
    expect(doc.paths!['/webhooks/payments']!.post!.security).toEqual([{ webhookSignature: [] }]);
    expect(doc.paths!['/subscriptions']!.post!.security).toBeUndefined(); // inherits global bearerAuth
    expect(Object.keys(doc.paths!['/subscriptions']!.post!.responses!)).toEqual(expect.arrayContaining(['201', '400', '401', '403', '409', '500']));
  });

  it('is served as JSON and as Swagger UI', async () => {
    const app = createApp();
    const spec = await request(app).get('/api/docs/openapi.json');
    expect(spec.status).toBe(200);
    expect(spec.body.openapi).toBe('3.1.0');
    const ui = await request(app).get('/api/docs/');
    expect(ui.status).toBe(200);
    expect(ui.text).toContain('swagger-ui');
  });
});

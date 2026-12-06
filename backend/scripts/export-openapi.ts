/**
 * Writes the OpenAPI document to ../docs/openapi.json, so it can be read or
 * imported (Postman, Insomnia, code generators) without running the server.
 *   npm run docs:openapi
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildOpenApiDocument } from '../src/docs/openapi';

const target = join(__dirname, '..', '..', 'docs', 'openapi.json');
writeFileSync(target, `${JSON.stringify(buildOpenApiDocument(), null, 2)}\n`);
console.log(`OpenAPI document written to ${target}`);

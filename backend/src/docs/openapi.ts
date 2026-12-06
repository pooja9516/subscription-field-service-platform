import { z } from 'zod';
import type { OpenAPIV3_1 } from 'openapi-types';
import * as auth from '../modules/auth/auth.schemas';
import * as users from '../modules/users/users.schemas';
import * as branches from '../modules/branches/branches.schemas';
import * as customers from '../modules/customers/customers.schemas';
import * as catalog from '../modules/catalog/catalog.schemas';
import * as subs from '../modules/subscriptions/subscriptions.schemas';
import * as billing from '../modules/billing/billing.schemas';
import * as jobs from '../modules/installations/installations.schemas';
import * as overrides from '../modules/activation/overrides.schemas';
import * as audit from '../modules/audit/audit.schemas';
import * as webhooks from '../modules/webhooks/webhooks.schemas';

/**
 * OpenAPI 3.1 description of the API.
 *
 * Request bodies, query and path parameters are GENERATED from the same Zod
 * schemas the `validate()` middleware enforces, so the documentation cannot
 * drift from the real validation. Response bodies are described by the
 * hand-written components below. tests/unit/openapi.test.ts checks that the
 * document is valid OpenAPI and that every route in the code is documented
 * (and every documented route exists).
 */

type Schema = OpenAPIV3_1.SchemaObject;
type Role = 'SUPER_ADMIN' | 'BRANCH_ADMIN' | 'FIELD_ENGINEER' | 'CUSTOMER';

/** Zod -> JSON Schema for what the CLIENT sends (input side of transforms). */
function jsonSchema(schema: z.ZodType): Schema {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Schema & { $schema?: string };
  return rest;
}

type Param = Record<string, unknown> & { name: string; in: string };

function parameters(schema: z.ZodType | undefined, location: 'query' | 'path'): Param[] {
  if (!schema) return [];
  const json = jsonSchema(schema);
  const required = new Set(json.required ?? []);
  return Object.entries(json.properties ?? {}).map(([name, prop]) => ({
    name,
    in: location,
    required: location === 'path' || required.has(name),
    schema: prop as Schema,
    ...((prop as Schema).description ? { description: (prop as Schema).description } : {}),
  }));
}

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const dataOf = (schema: object): Schema => ({ type: 'object', required: ['data'], properties: { data: schema } });
const pageOf = (item: object): Schema => ({
  type: 'object',
  required: ['data', 'meta'],
  properties: { data: { type: 'array', items: item }, meta: ref('PageMeta') },
});
const json = (schema: object) => ({ 'application/json': { schema } });

const ERROR_TEXT: Record<number, string> = {
  400: 'Validation failed (details lists each field) or malformed request',
  401: 'Missing, invalid or expired token',
  403: 'Role not allowed for this operation',
  404: 'Not found, or outside your scope (existence is not revealed)',
  409: 'Conflict with the current state (duplicate, stale version, wrong status)',
  413: 'Request body too large',
  422: 'Business rule violation',
  429: 'Too many attempts; try again later',
  502: 'Payment provider unavailable; safe to retry',
};

interface Op {
  tag: string;
  summary: string;
  description?: string;
  /** Roles allowed; omitted = public (no token). */
  roles?: Role[] | 'any';
  params?: z.ZodType;
  query?: z.ZodType;
  body?: z.ZodType;
  headers?: Param[];
  /** Success status -> [description, schema]. */
  ok: Record<number, [string, object?]>;
  errors?: number[];
  security?: OpenAPIV3_1.SecurityRequirementObject[];
}

function operation(op: Op): OpenAPIV3_1.OperationObject {
  const authed = op.roles !== undefined;
  const errors = new Set([400, ...(op.errors ?? []), ...(authed ? [401] : []), ...(Array.isArray(op.roles) ? [403] : [])]);
  const roleText = op.roles === 'any' ? 'Any authenticated role.' : Array.isArray(op.roles) ? `Roles: ${op.roles.join(', ')}.` : 'Public.';
  const responses: OpenAPIV3_1.ResponsesObject = {};
  for (const [status, [description, schema]] of Object.entries(op.ok)) {
    responses[status] = { description, ...(schema ? { content: json(schema) } : {}) };
  }
  for (const status of [...errors].sort()) {
    responses[String(status)] = { description: ERROR_TEXT[status] ?? 'Error', content: json(ref('Error')) };
  }
  responses['500'] = { description: 'Unexpected error (no internals exposed; quote the requestId)', content: json(ref('Error')) };

  return {
    tags: [op.tag],
    summary: op.summary,
    description: [roleText, op.description].filter(Boolean).join('\n\n'),
    ...(op.security ? { security: op.security } : authed ? {} : { security: [] }),
    parameters: [...parameters(op.params, 'path'), ...parameters(op.query, 'query'), ...(op.headers ?? [])] as unknown as OpenAPIV3_1.ParameterObject[],
    ...(op.body ? { requestBody: { required: true, content: json(jsonSchema(op.body)) } } : {}),
    responses,
  };
}

const OFFICE: Role[] = ['SUPER_ADMIN', 'BRANCH_ADMIN'];
const OFFICE_OR_CUSTOMER: Role[] = ['SUPER_ADMIN', 'BRANCH_ADMIN', 'CUSTOMER'];
const ALL: Role[] = ['SUPER_ADMIN', 'BRANCH_ADMIN', 'FIELD_ENGINEER', 'CUSTOMER'];
const SA: Role[] = ['SUPER_ADMIN'];
const OBJ = { type: 'object' } as const;

/** path (OpenAPI style, e.g. /users/{id}) -> method -> operation */
const routes: Record<string, Partial<Record<'get' | 'post' | 'patch' | 'delete', Op>>> = {
  '/health': { get: { tag: 'Health', summary: 'Liveness probe', ok: { 200: ['Process is up', dataOf(OBJ)] }, errors: [] } },
  '/health/ready': { get: { tag: 'Health', summary: 'Readiness probe (checks the database)', ok: { 200: ['Ready', dataOf(OBJ)] }, errors: [503] } },

  '/auth/register': {
    post: { tag: 'Auth', summary: 'Customer self-registration', description: 'Creates a CUSTOMER login and its customer record. The role cannot be chosen.', body: auth.registerBody, ok: { 201: ['Registered; returns an access token', dataOf(ref('TokenResponse'))] }, errors: [409, 422] },
  },
  '/auth/login': {
    post: { tag: 'Auth', summary: 'Log in', description: 'Rate limited per IP + email. Wrong email and wrong password give the same 401.', body: auth.loginBody, ok: { 200: ['Access token', dataOf(ref('TokenResponse'))] }, errors: [401, 429] },
  },
  '/auth/me': { get: { tag: 'Auth', summary: 'Current user profile', roles: 'any', ok: { 200: ['Profile', dataOf(ref('User'))] } } },
  '/auth/change-password': {
    post: { tag: 'Auth', summary: 'Change own password', roles: 'any', body: auth.changePasswordBody, ok: { 200: ['Changed', dataOf(OBJ)] } },
  },

  '/users': {
    get: { tag: 'Users', summary: 'List staff users', roles: OFFICE, query: users.listUsersQuery, ok: { 200: ['Page of users', pageOf(ref('User'))] } },
    post: { tag: 'Users', summary: 'Create a staff user', description: 'Branch Admins can only create engineers in their branch.', roles: OFFICE, body: users.createUserBody, ok: { 201: ['Created', dataOf(ref('User'))] }, errors: [409, 422] },
  },
  '/users/{id}': {
    get: { tag: 'Users', summary: 'Get a user', roles: OFFICE, params: users.idParams, ok: { 200: ['User', dataOf(ref('User'))] }, errors: [404] },
    patch: { tag: 'Users', summary: 'Update / deactivate a user', description: 'An engineer with open jobs cannot be deactivated or moved (409).', roles: OFFICE, params: users.idParams, body: users.updateUserBody, ok: { 200: ['Updated', dataOf(ref('User'))] }, errors: [404, 409, 422] },
  },

  '/branches/public': { get: { tag: 'Branches', summary: 'Active branches (for the registration form)', ok: { 200: ['Branches', dataOf({ type: 'array', items: OBJ })] }, errors: [] } },
  '/branches': {
    get: { tag: 'Branches', summary: 'List branches', roles: OFFICE, query: branches.listBranchesQuery, ok: { 200: ['Page of branches', pageOf(OBJ)] } },
    post: { tag: 'Branches', summary: 'Create a branch', roles: SA, body: branches.createBranchBody, ok: { 201: ['Created', dataOf(OBJ)] }, errors: [409] },
  },
  '/branches/{id}': {
    get: { tag: 'Branches', summary: 'Get a branch with stats', roles: OFFICE, params: users.idParams, ok: { 200: ['Branch', dataOf(OBJ)] }, errors: [404] },
    patch: { tag: 'Branches', summary: 'Update / deactivate a branch', roles: SA, params: users.idParams, body: branches.updateBranchBody, ok: { 200: ['Updated', dataOf(OBJ)] }, errors: [404, 409] },
  },

  '/customers': {
    get: { tag: 'Customers', summary: 'List customers', roles: OFFICE, query: customers.listCustomersQuery, ok: { 200: ['Page of customers', pageOf(OBJ)] } },
    post: { tag: 'Customers', summary: 'Create a customer (office)', roles: OFFICE, body: customers.createCustomerBody, ok: { 201: ['Created', dataOf(OBJ)] }, errors: [409, 422] },
  },
  '/customers/{customerId}': {
    get: { tag: 'Customers', summary: 'Get a customer', roles: OFFICE_OR_CUSTOMER, params: customers.customerParams, ok: { 200: ['Customer', dataOf(OBJ)] }, errors: [404] },
    patch: { tag: 'Customers', summary: 'Update a customer', roles: OFFICE_OR_CUSTOMER, params: customers.customerParams, body: customers.updateCustomerBody, ok: { 200: ['Updated', dataOf(OBJ)] }, errors: [404, 409] },
  },
  '/customers/{customerId}/addresses': {
    get: { tag: 'Customers', summary: "List a customer's addresses", roles: OFFICE_OR_CUSTOMER, params: customers.customerParams, query: customers.listAddressesQuery, ok: { 200: ['Addresses', pageOf(OBJ)] }, errors: [404] },
    post: { tag: 'Customers', summary: 'Add an address', roles: OFFICE_OR_CUSTOMER, params: customers.customerParams, body: customers.createAddressBody, ok: { 201: ['Created', dataOf(OBJ)] }, errors: [404] },
  },
  '/customers/{customerId}/addresses/{addressId}': {
    get: { tag: 'Customers', summary: 'Get an address', roles: OFFICE_OR_CUSTOMER, params: customers.addressParams, ok: { 200: ['Address', dataOf(OBJ)] }, errors: [404] },
    patch: { tag: 'Customers', summary: 'Update an address', description: 'Once used by a subscription, only the label can change (409).', roles: OFFICE_OR_CUSTOMER, params: customers.addressParams, body: customers.updateAddressBody, ok: { 200: ['Updated', dataOf(OBJ)] }, errors: [404, 409] },
    delete: { tag: 'Customers', summary: 'Delete or archive an address', description: 'Deleted if never used, archived if only ended subscriptions, 409 while a live one exists.', roles: OFFICE_OR_CUSTOMER, params: customers.addressParams, ok: { 200: ['Deleted or archived', dataOf(OBJ)] }, errors: [404, 409] },
  },

  '/services': {
    get: { tag: 'Catalogue', summary: 'List services', description: 'Non-admins see active services only.', roles: 'any', query: catalog.listServicesQuery, ok: { 200: ['Page of services', pageOf(OBJ)] } },
    post: { tag: 'Catalogue', summary: 'Create a service', roles: SA, body: catalog.createServiceBody, ok: { 201: ['Created', dataOf(OBJ)] }, errors: [409] },
  },
  '/services/{id}': {
    get: { tag: 'Catalogue', summary: 'Get a service', roles: 'any', params: catalog.idParams, ok: { 200: ['Service', dataOf(OBJ)] }, errors: [404] },
    patch: { tag: 'Catalogue', summary: 'Update a service', roles: SA, params: catalog.idParams, body: catalog.updateServiceBody, ok: { 200: ['Updated', dataOf(OBJ)] }, errors: [404] },
  },
  '/plans': {
    get: { tag: 'Catalogue', summary: 'List plans', description: 'Non-admins see active plans of active services only.', roles: 'any', query: catalog.listPlansQuery, ok: { 200: ['Page of plans', pageOf(ref('Plan'))] } },
    post: { tag: 'Catalogue', summary: 'Create a plan', roles: SA, body: catalog.createPlanBody, ok: { 201: ['Created', dataOf(ref('Plan'))] }, errors: [404, 409] },
  },
  '/plans/{id}': {
    get: { tag: 'Catalogue', summary: 'Get a plan', roles: 'any', params: catalog.idParams, ok: { 200: ['Plan', dataOf(ref('Plan'))] }, errors: [404] },
    patch: { tag: 'Catalogue', summary: 'Update a plan (price changes affect new purchases only)', roles: SA, params: catalog.idParams, body: catalog.updatePlanBody, ok: { 200: ['Updated', dataOf(ref('Plan'))] }, errors: [404] },
  },

  '/subscriptions': {
    get: { tag: 'Subscriptions', summary: 'List subscriptions', roles: OFFICE_OR_CUSTOMER, query: subs.listSubscriptionsQuery, ok: { 200: ['Page of subscriptions', pageOf(ref('Subscription'))] } },
    post: { tag: 'Subscriptions', summary: 'Purchase a plan', description: 'Creates the subscription (with an immutable plan snapshot), its invoice and the first installation job in one transaction. 409 if the address already has a live subscription for the service.', roles: OFFICE_OR_CUSTOMER, body: subs.createSubscriptionBody, ok: { 201: ['Created (PENDING)', dataOf(ref('Subscription'))] }, errors: [404, 409, 422] },
  },
  '/subscriptions/expire-due': {
    post: { tag: 'Subscriptions', summary: 'Maintenance: expire ended subscriptions (batch)', roles: SA, ok: { 200: ['Number expired in this batch', dataOf({ type: 'object', properties: { expired: { type: 'integer' } } })] } },
  },
  '/subscriptions/{id}': {
    get: { tag: 'Subscriptions', summary: 'Get a subscription with invoice and installation attempts', roles: OFFICE_OR_CUSTOMER, params: subs.subscriptionParams, ok: { 200: ['Subscription', dataOf(ref('Subscription'))] }, errors: [404] },
  },
  '/subscriptions/{id}/cancel': {
    post: { tag: 'Subscriptions', summary: 'Cancel a subscription', description: 'Customers may cancel PENDING only. Open invoice -> VOID; paid -> payment flagged for refund; open jobs -> CANCELLED; pending overrides -> REJECTED.', roles: OFFICE_OR_CUSTOMER, params: subs.subscriptionParams, body: subs.cancelSubscriptionBody, ok: { 200: ['Cancelled', dataOf(ref('Subscription'))] }, errors: [404, 409] },
  },

  '/invoices': { get: { tag: 'Billing', summary: 'List invoices', roles: OFFICE_OR_CUSTOMER, query: billing.listInvoicesQuery, ok: { 200: ['Page of invoices', pageOf(ref('Invoice'))] } } },
  '/invoices/{id}': { get: { tag: 'Billing', summary: 'Get an invoice with its payments', roles: OFFICE_OR_CUSTOMER, params: billing.idParams, ok: { 200: ['Invoice', dataOf(ref('Invoice'))] }, errors: [404] } },
  '/invoices/{id}/payments': {
    post: {
      tag: 'Billing', summary: 'Start checkout (create a payment)', roles: OFFICE_OR_CUSTOMER, params: billing.idParams,
      description: 'Amount and currency always come from the invoice; any body is ignored. The same Idempotency-Key returns the same payment (200 + Idempotent-Replayed: true). The outcome arrives later via the payment webhook.',
      headers: [{ name: 'Idempotency-Key', in: 'header', required: true, schema: jsonSchema(billing.idempotencyKeyHeader), description: 'One key per payment attempt, generated by the client.' }],
      ok: { 201: ['Payment created', dataOf(ref('CheckoutResult'))], 200: ['Replay of an earlier request with this key', dataOf(ref('CheckoutResult'))] },
      errors: [404, 409, 502],
    },
  },
  '/payments': { get: { tag: 'Billing', summary: 'List payments (incl. refund review queue)', roles: OFFICE, query: billing.listPaymentsQuery, ok: { 200: ['Page of payments', pageOf(ref('Payment'))] } } },
  '/payments/{id}': { get: { tag: 'Billing', summary: 'Get a payment', roles: OFFICE_OR_CUSTOMER, params: billing.idParams, ok: { 200: ['Payment', dataOf(ref('Payment'))] }, errors: [404] } },

  '/webhooks/payments': {
    post: {
      tag: 'Payment webhooks', summary: 'Payment provider webhook', security: [{ webhookSignature: [] }],
      description: [
        'Called by the payment provider, not by users. Authenticated by `X-Webhook-Signature: v1=<hex HMAC-SHA256(secret, "<X-Webhook-Timestamp>.<raw body>")>`; timestamps older/newer than the tolerance are rejected.',
        'Responds 200 for every event that was durably handled (processed, duplicate, ignored, flagged) so the provider stops retrying. 409 = payment not known yet (retry later). Not stored on 401/409.',
      ].join('\n\n'),
      headers: [
        { name: 'X-Webhook-Timestamp', in: 'header', required: true, schema: { type: 'string', pattern: '^\\d{1,12}$' } },
        { name: 'X-Webhook-Signature', in: 'header', required: true, schema: { type: 'string', pattern: '^v1=[0-9a-f]{64}$' } },
      ],
      ok: { 200: ['Handled', dataOf(ref('WebhookResult'))] },
      errors: [401, 409, 413],
    },
  },
  '/dev/mock-payments/{id}/simulate': {
    post: { tag: 'Payment webhooks', summary: 'DEMO: make the mock provider send a signed webhook', description: 'Only mounted when ENABLE_PAYMENT_SIMULATOR=true. Sends real signed HTTP webhooks to this API.', roles: OFFICE_OR_CUSTOMER, params: webhooks.idParams, body: webhooks.simulateBody, ok: { 200: ['Delivered; per-delivery results', dataOf(OBJ)], 202: ['Scheduled (delaySeconds > 0)', dataOf(OBJ)] }, errors: [404] },
  },

  '/installation-jobs': {
    get: { tag: 'Installation', summary: 'List installation jobs', description: 'Engineers see jobs assigned to them; customers a reduced view of their own.', roles: ALL, query: jobs.listJobsQuery, ok: { 200: ['Page of jobs', pageOf(ref('InstallationJob'))] } },
    post: { tag: 'Installation', summary: 'Open a new installation attempt', description: 'After a FAILED or CANCELLED attempt, for a PENDING subscription.', roles: OFFICE, body: jobs.createJobBody, ok: { 201: ['Created', dataOf(ref('InstallationJob'))] }, errors: [404, 409, 422] },
  },
  '/installation-jobs/{id}': {
    get: { tag: 'Installation', summary: 'Get a job (staff also get the update history)', roles: ALL, params: jobs.jobParams, ok: { 200: ['Job', dataOf(ref('InstallationJob'))] }, errors: [404] },
  },
  '/installation-jobs/{id}/assign': {
    post: { tag: 'Installation', summary: 'Assign, reassign or reschedule', description: 'Engineer must be an active FIELD_ENGINEER of the job\'s branch. `version` must match (409 otherwise).', roles: OFFICE, params: jobs.jobParams, body: jobs.assignJobBody, ok: { 200: ['Assigned', dataOf(ref('InstallationJob'))] }, errors: [404, 409, 422] },
  },
  '/installation-jobs/{id}/cancel': {
    post: { tag: 'Installation', summary: 'Cancel an open job (office wins over offline engineer updates)', roles: OFFICE, params: jobs.jobParams, body: jobs.cancelJobBody, ok: { 200: ['Cancelled', dataOf(ref('InstallationJob'))] }, errors: [404, 409] },
  },
  '/installation-jobs/{id}/updates': {
    post: {
      tag: 'Installation', summary: 'Engineer status update (idempotent)', roles: ['FIELD_ENGINEER'], params: jobs.jobParams, body: jobs.engineerUpdateBody,
      description: 'Error `details.reason`: NOT_ASSIGNED (403), INVALID_TRANSITION (422), JOB_CANCELLED / STALE_VERSION / DEPENDENCY_NOT_APPLIED / DEPENDENCY_MISSING (409), with currentStatus and currentVersion. Retrying the same idempotencyKey returns the same answer.',
      ok: { 201: ['Applied', dataOf(ref('EngineerUpdateResult'))], 200: ['Replay of an applied update', dataOf(ref('EngineerUpdateResult'))] },
      errors: [404, 409, 422],
    },
  },
  '/sync/installation-updates': {
    post: {
      tag: 'Installation', summary: 'Offline sync: replay the device outbox', roles: ['FIELD_ENGINEER'], body: jobs.syncBody,
      description: 'Processed in order, each update in its own transaction. Always 200 with one result per update (APPLIED / CONFLICT / REJECTED are final; DEFERRED means retry later) plus the engineer\'s current jobs. An empty list just refreshes.',
      ok: { 200: ['Per-update results and current jobs', dataOf(ref('SyncResult'))] },
    },
  },

  '/activation-overrides': {
    get: { tag: 'Activation', summary: 'List override requests', roles: OFFICE, query: overrides.listOverridesQuery, ok: { 200: ['Page of requests', pageOf(ref('OverrideRequest'))] } },
    post: { tag: 'Activation', summary: 'Request activation without payment and/or installation', roles: OFFICE, body: overrides.createOverrideBody, ok: { 201: ['Requested', dataOf(ref('OverrideRequest'))] }, errors: [404, 409] },
  },
  '/activation-overrides/{id}': {
    get: { tag: 'Activation', summary: 'Get an override request', roles: OFFICE, params: overrides.overrideParams, ok: { 200: ['Request', dataOf(ref('OverrideRequest'))] }, errors: [404] },
  },
  '/activation-overrides/{id}/approve': {
    post: { tag: 'Activation', summary: 'Approve (activates with type OVERRIDE)', description: 'Four-eyes: not on your own request (403).', roles: SA, params: overrides.overrideParams, body: overrides.approveOverrideBody, ok: { 200: ['Approved', dataOf(ref('OverrideRequest'))] }, errors: [404, 409] },
  },
  '/activation-overrides/{id}/reject': {
    post: { tag: 'Activation', summary: 'Reject (note required)', roles: SA, params: overrides.overrideParams, body: overrides.rejectOverrideBody, ok: { 200: ['Rejected', dataOf(ref('OverrideRequest'))] }, errors: [404, 409] },
  },

  '/audit-logs': {
    get: { tag: 'Audit', summary: 'Read the audit log (append-only)', description: 'Branch Admins see entries of their branch only. `action` is exact, or a prefix when it ends with "." (e.g. `payment.`).', roles: OFFICE, query: audit.listAuditLogsQuery, ok: { 200: ['Page of entries, newest first', pageOf(ref('AuditLog'))] } },
  },
};

const uuid: Schema = { type: 'string', format: 'uuid' };
const dt: Schema = { type: 'string', format: 'date-time' };
const nullable = (s: object): Schema => ({ anyOf: [s, { type: 'null' }] });
const money: Schema = { type: 'integer', description: 'Amount in minor units (paise): 600000 = ₹6,000.00' };

const components: OpenAPIV3_1.ComponentsObject = {
  securitySchemes: {
    bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
    webhookSignature: { type: 'apiKey', in: 'header', name: 'X-Webhook-Signature', description: 'HMAC-SHA256 signature from the payment provider' },
  },
  schemas: {
    Error: {
      type: 'object',
      required: ['error'],
      properties: {
        error: {
          type: 'object',
          required: ['code', 'message', 'requestId'],
          properties: {
            code: { type: 'string', enum: ['VALIDATION_ERROR', 'BAD_REQUEST', 'UNAUTHENTICATED', 'FORBIDDEN', 'NOT_FOUND', 'CONFLICT', 'PAYLOAD_TOO_LARGE', 'TOO_MANY_REQUESTS', 'BUSINESS_RULE_VIOLATION', 'SERVICE_UNAVAILABLE', 'PAYMENT_PROVIDER_ERROR', 'INTERNAL_ERROR'] },
            message: { type: 'string' },
            details: { description: 'Field errors (array) or extra context (object)' },
            requestId: { type: 'string', description: 'Also sent as the X-Request-Id header' },
          },
        },
      },
      example: { error: { code: 'CONFLICT', message: 'The job was changed since you loaded it; reload and try again', details: { currentStatus: 'ASSIGNED', currentVersion: 3 }, requestId: '4f1c2b7e-…' } },
    },
    PageMeta: { type: 'object', properties: { page: { type: 'integer' }, pageSize: { type: 'integer' }, total: { type: 'integer' } } },
    TokenResponse: { type: 'object', properties: { accessToken: { type: 'string' }, tokenType: { type: 'string', const: 'Bearer' }, expiresIn: { type: 'integer' }, user: ref('User') } },
    User: { type: 'object', properties: { id: uuid, email: { type: 'string' }, fullName: { type: 'string' }, phone: nullable({ type: 'string' }), role: { type: 'string', enum: ALL }, branchId: nullable(uuid), isActive: { type: 'boolean' } } },
    Plan: { type: 'object', properties: { id: uuid, serviceId: uuid, code: { type: 'string' }, name: { type: 'string' }, priceMinor: money, currency: { type: 'string', const: 'INR' }, durationMonths: { type: 'integer' }, terms: { type: 'string' }, isActive: { type: 'boolean' } } },
    Subscription: {
      type: 'object',
      properties: {
        id: uuid, customerId: uuid, addressId: uuid, planId: uuid, serviceId: uuid,
        status: { type: 'string', enum: ['PENDING', 'ACTIVE', 'CANCELLED', 'EXPIRED'] },
        planNameSnapshot: { type: 'string' }, serviceNameSnapshot: { type: 'string' }, priceMinorSnapshot: money, currencySnapshot: { type: 'string' }, durationMonthsSnapshot: { type: 'integer' },
        activationType: nullable({ type: 'string', enum: ['AUTOMATIC', 'OVERRIDE'] }),
        activatedAt: nullable(dt), startDate: nullable(dt), endDate: nullable(dt), cancelledAt: nullable(dt),
        invoice: { type: 'object', properties: { id: uuid, number: { type: 'integer' }, amountMinor: money, status: { type: 'string', enum: ['OPEN', 'PAID', 'VOID'] } } },
        installationJobs: { type: 'array', items: OBJ, description: 'Detail view only: all attempts' },
      },
    },
    Invoice: { type: 'object', properties: { id: uuid, number: { type: 'integer' }, displayNumber: { type: 'string', example: 'INV-000042' }, subscriptionId: uuid, amountMinor: money, currency: { type: 'string' }, status: { type: 'string', enum: ['OPEN', 'PAID', 'VOID'] }, paidAt: nullable(dt), paidByPaymentId: nullable(uuid) } },
    Payment: {
      type: 'object',
      properties: {
        id: uuid, invoiceId: uuid, provider: { type: 'string' }, providerPaymentId: { type: 'string' },
        status: { type: 'string', enum: ['PENDING', 'SUCCEEDED', 'FAILED', 'AMOUNT_MISMATCH'] },
        amountMinor: money, currency: { type: 'string' }, reportedAmountMinor: nullable(money), reportedCurrency: nullable({ type: 'string' }),
        failureReason: nullable({ type: 'string' }), refundRequired: { type: 'boolean' }, refundReason: nullable({ type: 'string' }), succeededAt: nullable(dt),
      },
    },
    CheckoutResult: { type: 'object', properties: { payment: ref('Payment'), checkoutUrl: nullable({ type: 'string', description: 'Hosted checkout page; null on a replay' }) } },
    WebhookResult: { type: 'object', properties: { received: { type: 'boolean', const: true }, eventId: { type: 'string' }, result: { type: 'string', enum: ['processed', 'duplicate', 'ignored', 'flagged'] } } },
    InstallationJob: {
      type: 'object',
      properties: {
        id: uuid, subscriptionId: uuid, attemptNumber: { type: 'integer' },
        status: { type: 'string', enum: ['PENDING', 'ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'FAILED', 'CANCELLED'] },
        version: { type: 'integer', description: 'Optimistic concurrency version (staff views only)' },
        assignedEngineerId: nullable(uuid), preferredDate: nullable(dt), scheduledAt: nullable(dt), startedAt: nullable(dt), completedAt: nullable(dt), cancelledAt: nullable(dt),
        failureReason: nullable({ type: 'string' }), cancellationReason: nullable({ type: 'string' }), notes: nullable({ type: 'string' }),
        updates: { type: 'array', items: ref('InstallationUpdate'), description: 'Detail view for staff only' },
      },
    },
    InstallationUpdate: {
      type: 'object',
      properties: {
        id: uuid, jobId: uuid, engineerId: uuid, idempotencyKey: { type: 'string' }, dependsOnKey: nullable({ type: 'string' }), baseVersion: { type: 'integer' },
        toStatus: { type: 'string', enum: ['IN_PROGRESS', 'COMPLETED', 'FAILED'] }, outcome: { type: 'string', enum: ['APPLIED', 'CONFLICT', 'REJECTED'] },
        outcomeReason: nullable({ type: 'string' }), resultingVersion: nullable({ type: 'integer' }), clientRecordedAt: dt, receivedAt: dt,
      },
    },
    JobState: { type: 'object', properties: { id: uuid, status: { type: 'string' }, version: { type: 'integer' } } },
    EngineerUpdateResult: { type: 'object', properties: { update: ref('InstallationUpdate'), job: ref('JobState'), activated: { type: 'boolean' } } },
    SyncResult: {
      type: 'object',
      properties: {
        serverTime: dt,
        summary: { type: 'object', additionalProperties: { type: 'integer' }, example: { APPLIED: 1, CONFLICT: 1 } },
        results: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              idempotencyKey: { type: 'string' }, jobId: uuid,
              outcome: { type: 'string', enum: ['APPLIED', 'CONFLICT', 'REJECTED', 'DEFERRED'] },
              reason: nullable({ type: 'string', enum: ['NOT_ASSIGNED', 'INVALID_TRANSITION', 'JOB_CANCELLED', 'STALE_VERSION', 'DEPENDENCY_NOT_APPLIED', 'DEPENDENCY_MISSING', 'JOB_NOT_FOUND', 'IDEMPOTENCY_KEY_REUSED'] }),
              message: nullable({ type: 'string' }), replayed: { type: 'boolean' }, retry: { type: 'boolean', description: 'Keep in the outbox and send again later' },
              updateId: nullable(uuid), job: nullable(ref('JobState')), activated: { type: 'boolean' },
            },
          },
        },
        jobs: { type: 'array', items: ref('InstallationJob'), description: 'Open jobs assigned to the engineer plus jobs touched by this batch' },
      },
    },
    OverrideRequest: {
      type: 'object',
      properties: {
        id: uuid, subscriptionId: uuid, status: { type: 'string', enum: ['PENDING', 'APPROVED', 'REJECTED'] }, reason: { type: 'string' },
        requestedAt: dt, decidedAt: nullable(dt), decisionNote: nullable({ type: 'string' }), requestedBy: OBJ, decidedBy: nullable(OBJ),
        conditions: { type: 'object', properties: { paymentReceived: { type: 'boolean' }, installationCompleted: { type: 'boolean' } } },
      },
    },
    AuditLog: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Sequential id (string, as it is a 64-bit integer)' }, action: { type: 'string', example: 'payment.succeeded' },
        entityType: { type: 'string' }, entityId: { type: 'string' }, branchId: nullable(uuid), metadata: {}, requestId: nullable({ type: 'string' }), createdAt: dt,
        actor: nullable({ type: 'object', properties: { id: uuid, fullName: { type: 'string' }, role: { type: 'string' } } }),
      },
    },
  },
};

export function buildOpenApiDocument(): OpenAPIV3_1.Document {
  const paths: OpenAPIV3_1.PathsObject = {};
  for (const [path, methods] of Object.entries(routes)) {
    paths[path] = Object.fromEntries(Object.entries(methods).map(([method, op]) => [method, operation(op!)]));
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'Subscription & Field Service Management API',
      version: '1.0.0',
      description: [
        'REST API for subscriptions, payments (signed webhooks), installation jobs with offline sync, and audited activation.',
        'All amounts are integers in minor units (paise). All times are ISO 8601 UTC.',
        'Success: `{ data, meta? }`. Error: `{ error: { code, message, details?, requestId } }`.',
      ].join('\n\n'),
    },
    servers: [{ url: '/api/v1' }],
    security: [{ bearerAuth: [] }],
    tags: ['Health', 'Auth', 'Users', 'Branches', 'Customers', 'Catalogue', 'Subscriptions', 'Billing', 'Payment webhooks', 'Installation', 'Activation', 'Audit'].map((name) => ({ name })),
    paths,
    components,
  };
}

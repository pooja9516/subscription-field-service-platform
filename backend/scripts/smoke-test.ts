/**
 * End-to-end smoke test against a RUNNING stack (local, Docker Compose or CI).
 * It walks the full business flow over HTTP exactly as the web app does:
 *
 *   super admin sets up branch / service / plan / staff
 *   -> customer registers, adds an address, buys a plan
 *   -> pays (idempotent checkout) -> mock provider sends signed webhooks (3x, duplicates)
 *   -> branch admin creates + assigns the installation job
 *   -> engineer syncs two offline updates (start, complete) -> subscription ACTIVE
 *   -> replayed sync changes nothing; RBAC and webhook-signature checks; audit trail.
 *
 * Usage (credentials come from the environment, nothing is hard-coded):
 *   SMOKE_BASE_URL=http://localhost:8080/api/v1 \
 *   SMOKE_ADMIN_EMAIL=... SMOKE_ADMIN_PASSWORD=... npm run smoke
 * Needs ENABLE_PAYMENT_SIMULATOR=true on the API (demo / CI only).
 * Every run uses fresh random codes and e-mails, so it can be repeated.
 */
import { randomBytes, randomUUID } from 'node:crypto';

const BASE = (process.env.SMOKE_BASE_URL ?? 'http://localhost:4000/api/v1').replace(/\/$/, '');
const ADMIN_EMAIL = process.env.SMOKE_ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.SMOKE_ADMIN_PASSWORD;

interface Res<T = any> { status: number; body: { data: T; error?: { code: string; message: string } }; headers: Headers }

async function call<T = any>(method: string, path: string, opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Res<T>> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      ...opts.headers,
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Res<T>['body'], headers: res.headers };
}

let passed = 0;
function check(name: string, condition: boolean, detail?: unknown): void {
  if (!condition) {
    console.error(`FAIL  ${name}`);
    if (detail !== undefined) console.error(JSON.stringify(detail, null, 2));
    process.exit(1);
  }
  passed += 1;
  console.log(`PASS  ${name}`);
}

function expectStatus(name: string, res: Res, status: number): void {
  check(`${name} -> ${status}`, res.status === status, { got: res.status, body: res.body });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const password = () => `Pw1-${randomBytes(12).toString('base64url')}`;

async function login(email: string, pw: string): Promise<string> {
  const res = await call('POST', '/auth/login', { body: { email, password: pw } });
  expectStatus(`login ${email.split('@')[0]}`, res, 200);
  return res.body.data.accessToken as string;
}

async function main(): Promise<void> {
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD) throw new Error('Set SMOKE_ADMIN_EMAIL and SMOKE_ADMIN_PASSWORD');
  const run = randomBytes(3).toString('hex').toUpperCase();
  const mail = (who: string) => `${who}.${run.toLowerCase()}@smoke.example.com`;
  console.log(`Smoke test run ${run} against ${BASE}`);

  const ready = await call('GET', '/health/ready');
  expectStatus('readiness probe', ready, 200);

  const sa = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
  const branch = await call('POST', '/branches', { token: sa, body: { code: `SMK-${run}`, name: `Smoke ${run}` } });
  expectStatus('create branch', branch, 201);
  const branchId = branch.body.data.id as string;

  const service = await call('POST', '/services', { token: sa, body: { code: `SVC-${run}`, name: `Smoke Service ${run}` } });
  expectStatus('create service', service, 201);
  const plan = await call('POST', '/plans', {
    token: sa,
    body: { serviceId: service.body.data.id, code: `PLN-${run}`, name: 'Annual', priceMinor: 49_900, durationMonths: 12, terms: 'Smoke test terms and conditions.' },
  });
  expectStatus('create plan', plan, 201);

  const adminPw = password();
  const engineerPw = password();
  expectStatus('create branch admin', await call('POST', '/users', { token: sa, body: { email: mail('admin'), password: adminPw, fullName: 'Smoke Admin', role: 'BRANCH_ADMIN', branchId } }), 201);
  const engineer = await call('POST', '/users', { token: sa, body: { email: mail('engineer'), password: engineerPw, fullName: 'Smoke Engineer', role: 'FIELD_ENGINEER', branchId } });
  expectStatus('create field engineer', engineer, 201);

  const publicBranches = await call('GET', '/branches/public');
  check('new branch is listed for registration', publicBranches.body.data.some((b: { id: string }) => b.id === branchId));

  const customerPw = password();
  const reg = await call('POST', '/auth/register', { body: { email: mail('customer'), password: customerPw, fullName: 'Smoke Customer', branchId, role: 'SUPER_ADMIN' } });
  expectStatus('customer registers (role field ignored)', reg, 201);
  check('registered user is a CUSTOMER', reg.body.data.user.role === 'CUSTOMER', reg.body.data.user);
  const cu = reg.body.data.accessToken as string;
  const me = await call('GET', '/auth/me', { token: cu });
  const customerId = me.body.data.customer.id as string;

  const address = await call('POST', `/customers/${customerId}/addresses`, { token: cu, body: { label: 'Home', line1: '12 MG Road', city: 'Bengaluru', state: 'Karnataka', postalCode: '560001' } });
  expectStatus('add address', address, 201);

  const sub = await call('POST', '/subscriptions', { token: cu, body: { planId: plan.body.data.id, addressId: address.body.data.id } });
  expectStatus('buy plan', sub, 201);
  const subscriptionId = sub.body.data.id as string;
  check('new subscription is PENDING with an OPEN invoice of the plan price', sub.body.data.status === 'PENDING' && sub.body.data.invoice?.status === 'OPEN' && sub.body.data.invoice?.amountMinor === 49_900, sub.body.data);

  const invoiceId = sub.body.data.invoice.id as string;
  const key = `pay-${randomUUID()}`;
  const checkout = await call('POST', `/invoices/${invoiceId}/payments`, { token: cu, body: {}, headers: { 'Idempotency-Key': key } });
  expectStatus('checkout', checkout, 201);
  const again = await call('POST', `/invoices/${invoiceId}/payments`, { token: cu, body: {}, headers: { 'Idempotency-Key': key } });
  expectStatus('same Idempotency-Key replays', again, 200);
  check('replay returns the same payment', again.body.data.payment.id === checkout.body.data.payment.id && again.headers.get('idempotent-replayed') === 'true');

  const sim = await call('POST', `/dev/mock-payments/${checkout.body.data.payment.id}/simulate`, { token: cu, body: { outcome: 'success', deliveries: 3 } });
  expectStatus('mock provider delivers 3 identical signed webhooks', sim, 200);
  const results = (sim.body.data.deliveries as Array<{ status: number; result: string }>).map((d) => d.result).sort();
  check('exactly one delivery processed, the others are duplicates', JSON.stringify(results) === JSON.stringify(['duplicate', 'duplicate', 'processed']), sim.body.data);

  const invoice = await call('GET', `/invoices/${invoiceId}`, { token: cu });
  check('invoice PAID by exactly one SUCCEEDED payment, no refund flag', invoice.body.data.status === 'PAID' && invoice.body.data.payments.length === 1 && invoice.body.data.payments[0].status === 'SUCCEEDED' && !invoice.body.data.payments[0].refundRequired, invoice.body.data);
  check('subscription still PENDING (installation not done yet)', (await call('GET', `/subscriptions/${subscriptionId}`, { token: cu })).body.data.status === 'PENDING');

  const ba = await login(mail('admin'), adminPw);
  const jobs = await call('GET', `/installation-jobs?subscriptionId=${subscriptionId}`, { token: ba });
  check('purchase created installation attempt #1 (PENDING, unassigned)', jobs.body.data.length === 1 && jobs.body.data[0].status === 'PENDING' && jobs.body.data[0].attemptNumber === 1, jobs.body.data);
  const job = { body: { data: jobs.body.data[0] as { id: string; version: number } } };
  expectStatus('a second open job is refused', await call('POST', '/installation-jobs', { token: ba, body: { subscriptionId } }), 409);
  const scheduledAt = new Date(Date.now() + 24 * 3600_000).toISOString();
  const assigned = await call('POST', `/installation-jobs/${job.body.data.id}/assign`, { token: ba, body: { engineerId: engineer.body.data.id, version: job.body.data.version, scheduledAt } });
  expectStatus('assign engineer', assigned, 200);
  const stale = await call('POST', `/installation-jobs/${job.body.data.id}/cancel`, { token: ba, body: { version: job.body.data.version, reason: 'stale screen' } });
  expectStatus('cancel with an old version is refused (optimistic lock)', stale, 409);

  const en = await login(mail('engineer'), engineerPw);
  const pull = await call('POST', '/sync/installation-updates', { token: en, body: { updates: [] } });
  expectStatus('engineer pulls jobs', pull, 200);
  const myJob = pull.body.data.jobs.find((j: { id: string }) => j.id === job.body.data.id);
  check('assigned job is on the engineer device list', !!myJob && myJob.status === 'ASSIGNED', pull.body.data.jobs);

  const startKey = `upd-${randomUUID()}`;
  const updates = [
    { idempotencyKey: startKey, jobId: myJob.id, toStatus: 'IN_PROGRESS', baseVersion: myJob.version, clientRecordedAt: new Date(Date.now() - 60_000).toISOString() },
    { idempotencyKey: `upd-${randomUUID()}`, jobId: myJob.id, toStatus: 'COMPLETED', baseVersion: myJob.version + 1, dependsOnKey: startKey, clientRecordedAt: new Date().toISOString(), notes: 'Installed and tested' },
  ];
  const sync = await call('POST', '/sync/installation-updates', { token: en, body: { updates } });
  expectStatus('engineer syncs 2 queued updates', sync, 200);
  check('both updates APPLIED, second one activated the subscription', sync.body.data.results.map((r: { outcome: string }) => r.outcome).join() === 'APPLIED,APPLIED' && sync.body.data.results[1].activated === true, sync.body.data.results);

  const replay = await call('POST', '/sync/installation-updates', { token: en, body: { updates } });
  check('re-sending the same batch is a replay (nothing applied twice)', replay.body.data.results.every((r: { replayed: boolean; outcome: string }) => r.replayed && r.outcome === 'APPLIED'), replay.body.data.results);

  const active = await call('GET', `/subscriptions/${subscriptionId}`, { token: cu });
  check('subscription ACTIVE (automatic) with a 12-month term', active.body.data.status === 'ACTIVE' && active.body.data.activationType === 'AUTOMATIC' && !!active.body.data.endDate, active.body.data);

  expectStatus('customer cannot list all payments', await call('GET', '/payments', { token: cu }), 403);
  expectStatus('engineer cannot read subscriptions', await call('GET', '/subscriptions', { token: en }), 403);
  expectStatus('no token', await call('GET', '/subscriptions'), 401);
  const forged = await fetch(`${BASE}/webhooks/payments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-webhook-timestamp': String(Math.floor(Date.now() / 1000)), 'x-webhook-signature': `v1=${'0'.repeat(64)}` },
    body: JSON.stringify({ id: 'evt_forged', type: 'payment.succeeded' }),
  });
  check('forged webhook signature -> 401', forged.status === 401, { got: forged.status });

  await sleep(100);
  const audit = await call('GET', `/audit-logs?entityType=subscription&entityId=${subscriptionId}`, { token: ba });
  const actions = (audit.body.data as Array<{ action: string }>).map((a) => a.action);
  check('audit trail records purchase and activation', actions.includes('subscription.purchased') && actions.includes('subscription.activated'), actions);

  console.log(`\nAll ${passed} smoke checks passed.`);
}

main().catch((err: Error) => {
  console.error(`Smoke test error: ${err.message}`);
  process.exit(1);
});

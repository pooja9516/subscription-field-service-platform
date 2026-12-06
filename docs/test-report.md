# Test Report

Every number in this report comes from a test run that was actually executed on
the development machine. The main runs were on **5 December 2026**. After the
final changes (edit screens, demo data, small clean-ups) everything was run
again on **6 December 2026**; the numbers below are from that run unless a
section says otherwise.

- Windows 11, Node.js 20.17.0, npm 10.
- PostgreSQL 17 (embedded-postgres; a throwaway server is started per test run).

Nothing was estimated. Where something could **not** be run, this report says so
(see [What was not verified](#6-what-was-not-verified)).

## 1. Summary

| Suite | Tool | Result |
|-------|------|--------|
| Backend unit + integration | Jest 30 + Supertest, real PostgreSQL | **285 / 285 passed** (22 files). On 5 Dec: 282 / 282 in 3 consecutive full runs, 0 flaky |
| Backend coverage | Jest `--coverage` | **98.3 % lines**, 87.2 % branches, 98.4 % functions, 97.1 % statements |
| Frontend | Vitest 3 + Testing Library + fake-indexeddb | **43 / 43 passed** (7 files) |
| Frontend production build | `tsc --noEmit && vite build` | passes |
| End-to-end smoke test, through the frontend dev proxy (5 Dec) | `backend/scripts/smoke-test.ts` against API + Vite | **37 / 37 checks passed** |
| End-to-end smoke test, production build (5 and 6 Dec) | same script against the compiled build (`node dist/server.js`, `NODE_ENV=production`) | **37 / 37 checks passed** |
| GitHub Actions CI, [run #1](https://github.com/pooja9516/subscription-field-service-platform/actions/runs/47653325221) (6 Dec) | backend, frontend and e2e jobs on Linux | **all 3 jobs passed** (section 7) |
| Seed commands (6 Dec) | `db:seed`, `db:seed:demo` (twice), demo logins | all as expected (section 5, run 3) |
| Mutation checks (bugs inserted on purpose) | scripted: change code, run tests, restore | **every inserted bug was caught**: backend modules 7–12 + OpenAPI, frontend 13 / 13 |

## 2. Backend tests

Command: `cd backend && npm test`. The integration tests start a temporary embedded
PostgreSQL and apply the real migrations. They do not mock the database: constraints,
transactions and row locks are part of what is being tested.

| File | Tests | What it covers |
|------|------:|----------------|
| unit/dates.test.ts | 3 | month arithmetic for terms (31 Jan + 1 month = 28/29 Feb) |
| unit/env.test.ts | 5 | configuration validation; the API refuses to start with weak or missing secrets |
| unit/jwt-password.test.ts | 8 | JWT sign/verify (issuer, audience, expiry, algorithm), bcrypt hashing |
| unit/middleware.test.ts | 12 | authentication, RBAC, validation and error-handler shapes |
| unit/mock-provider.test.ts | 22 | webhook HMAC: valid, wrong secret, tampered body, old/future timestamp, malformed or repeated headers |
| unit/openapi.test.ts | 5 | spec is valid OpenAPI 3.1; **every route is documented and every documented route exists**; Swagger UI is served |
| integration/health.test.ts | 6 | liveness, readiness (503 when the DB is down), request id |
| integration/auth.test.ts | 16 | register (role cannot be injected), login, rate limit, change password |
| integration/authentication.test.ts | 9 | expired, forged and `alg:none` tokens; deactivated users |
| integration/users.test.ts | 16 | staff management, branch scoping, cannot deactivate yourself |
| integration/branches.test.ts | 13 | branch CRUD, public list, closed branches |
| integration/customers.test.ts | 16 | customers and addresses, ownership, archiving |
| integration/catalog.test.ts | 14 | services and plans, integer money, INR only |
| integration/subscriptions.test.ts | 23 | purchase snapshot, one live subscription per address and service, cancellation, expiry |
| integration/billing.test.ts | 15 | checkout idempotency (same key = same payment), amounts from the invoice only |
| integration/webhooks.test.ts | 27 | signature, duplicates (sequential and concurrent), amount/currency mismatch, late payment → refund flag, unknown payment, out-of-order events |
| integration/installations.test.ts | 18 | job creation, attempts, assignment rules (same branch, active engineer), optimistic version |
| integration/installation-updates.test.ts | 18 | engineer state machine, replay by key, key reuse with different content, stale version, cancelled job, auto-activation |
| integration/sync.test.ts | 14 | batch sync: order, dependsOn, DEFERRED vs stored outcomes, batch limit, pull of current jobs |
| integration/activation.test.ts | 14 | activation rule, override request/approve/reject, four-eyes, races |
| integration/audit.test.ts | 8 | append-only (UPDATE/DELETE refused by a database trigger), filters, branch scope, no secrets in metadata |
| integration/demo-seed.test.ts | 3 | demo data is created once (second run changes nothing), demo logins work, the demo customer can buy a plan through the API, weak password refused |
| **Total** | **285** | |

### Flakiness

On 5 December the full suite was run three times in a row: plain, with
coverage, and plain again. All three runs gave 282/282. On 6 December, after
the final changes, it was run twice (first with coverage, then plain):
285/285 both times. Concurrency tests that
depend on timing were replaced or backed up by **deterministic barrier tests**:
the test holds one transaction at a known point while the other one runs.

### Concurrency (race) tests

Each one sends competing requests at the same moment and checks the final
database state (test names in `activation`, `billing`, `webhooks`,
`installations`, `installation-updates` and `sync` test files):

| Race | Expected result (verified) |
|------|----------------------------|
| Payment webhook vs installation completion | subscription activated exactly once, by whichever arrives last |
| Override approval vs automatic activation | activated once; the approval or the automatic path wins cleanly, never both |
| Override approval vs subscription cancellation | either cancelled or active, never "active after cancel" |
| Job assignment vs engineer deactivation | a job is never assigned to a deactivated engineer |
| Same webhook delivered concurrently (5×) | one payment record, one "processed", the rest "duplicate" |
| Same checkout Idempotency-Key sent concurrently | exactly one payment; also a forced race where both pass the replay check and only one insert wins |
| Same offline update key sent concurrently (5×), same sync batch sent twice at once | applied exactly once; the others get the stored answer |
| Office double-submits "new attempt" | exactly one new installation job |
| Several concurrent cancellations of one job | exactly one applies |
| Concurrent override requests | only one pending request per subscription |

### Coverage (backend)

From `npm run test:coverage`:

| Metric | Covered |
|--------|--------:|
| Statements | 97.12 % (1929 / 1986) |
| Branches | 87.20 % (777 / 891) |
| Functions | 98.36 % (300 / 305) |
| Lines | 98.34 % (1780 / 1810) |

The lowest branch coverage is in configuration fallbacks (`config/env.ts`,
`lib/logger.ts`) and in defensive branches of the error handler. That code is
not business logic.

## 3. Mutation checks: do the tests really catch bugs?

A passing test suite only proves something if it fails when the code is wrong.
For the critical paths, bugs were inserted on purpose. For each one, the suite was
run, it had to fail, and the code was restored automatically. The final runs above
were made **after** restoring.

**Backend** (modules 7–12 and the API docs):

| Area | Bugs inserted | Caught |
|------|--------------:|-------:|
| Payment webhooks | duplicate-protection layers removed one at a time and together, signature check, amount check | all *(note 1)* |
| Installation jobs | 7 | 7 |
| Engineer updates | 10 (incl. removing the row lock: caught in 3 / 3 runs) | 10 |
| Offline sync | 6 | 6 *(note 2)* |
| Activation & overrides | 6 (incl. removing the subscription lock) | 6 *(note 3)* |
| Audit log | 6 (incl. leaking a password hash into metadata) | 6 |
| OpenAPI | renaming a route without documenting it | caught |

Notes:

1. Duplicate protection has two independent layers: a re-check inside the
   transaction, and a unique constraint on the event id. Removing **one** layer
   is safe by design, and the tests stay green, which is correct. Removing
   **both** fails 2 tests.
2. One mutation first survived: "key reuse ignores `dependsOnKey`". A new test was
   added for it, and it is now caught.
3. Removing the lock first survived the timing-based race test. A deterministic
   barrier test was added, which fails 3 / 3 times without the lock.

**Frontend** (13 / 13 caught):

| # | Bug inserted | Caught by |
|---|--------------|-----------|
| F1 | second offline update not linked to the first (`dependsOnKey`) | outbox / sync tests |
| F2 | DEFERRED treated as final (update silently dropped) | sync + outbox tests |
| F3 | pending updates not re-applied after a sync | sync + outbox tests |
| F4 | outbox not sent in recorded order | sync batch-order test |
| F5 | offline not detected | sync offline test |
| F6 | user logged out by a failed *login* (401 without a token) | client test |
| F7 | no automatic sync when the device comes back online | engineer screen test |
| F8 | another engineer's queued updates sent from a shared device | sync isolation test |
| F9 | new Idempotency-Key on every click (double payment risk) | subscription page test |
| F10 | Super Admin offered "Approve" on their own override request | overrides page test |
| F11 | Branch Admin offered approve/reject buttons | overrides page test |
| F12 | service worker also handles `/api` page loads (Swagger would be cached as the app) | service-worker test *(first survived; the test was extended)* |
| F13 | service worker without offline fallback | service-worker test |

## 4. Frontend tests

Command: `cd frontend && npm test`.

| File | Tests | What it covers |
|------|------:|----------------|
| offline/outbox.test.ts | 12 | the pure offline logic: allowed transitions (same state machine as the server), baseVersion, dependsOn chaining, optimistic state, merge with the server's state, the decision for each sync result |
| offline/sync.test.ts | 8 | the real IndexedDB store (fake-indexeddb) with a fake server that follows the API's rules: offline, in-order delivery, **lost response then retry (applied once)**, conflict rollback, DEFERRED, batching 120 → 50 + 50 + 20, two engineers on one device, server error |
| api/client.test.ts | 7 | headers, query strings, error shape → `ApiError`, field errors, 409 details, network error, 401 handling, non-JSON errors |
| pages/engineer/EngineerJobs.test.tsx | 3 | engineer screen: tap while offline (saved, "not sent yet", no network call); back online → sent automatically; conflict shown to the engineer |
| pages/pages.test.tsx | 3 | checkout re-uses the Idempotency-Key after a network error; four-eyes rule on the overrides screen |
| test/sw.test.ts | 4 | service worker in a fake worker environment: install caches the app shell, offline page load gets the cached app, API calls and `/api/docs` never cached |
| pages/editing.test.tsx | 6 | edit screens send exactly the right request: plan price change sends only `priceMinor` in paise and shows the snapshot note; address edit sends only changed fields (cleared field = `null`); the server's "address in use" message is shown; password change checks the repeat field before calling the API |
| **Total** | **43** | |

The mutation checks in section 3 were done on 5 December, before the edit
screens were added; they were not repeated for `editing.test.tsx`.

## 5. End-to-end smoke test

`backend/scripts/smoke-test.ts` (`npm run smoke`) drives the **whole business
flow over HTTP**, the way the web app does. It was run three times (runs 1 and
2 on 5 December, run 3 on 6 December):

1. **Through the Vite dev server's proxy** (the same path a browser uses), with
   the API on an embedded PostgreSQL. The frontend dev server also served the
   app shell on a deep link (`/login`) correctly.
2. **Against the pruned production build:**
   - built with `prisma generate` + `npm run build` + `npm prune --omit=dev`,
     the same steps as the Dockerfile;
   - run with `node dist/server.js` and `NODE_ENV=production`;
   - security headers were present (`X-Content-Type-Options: nosniff`, no
     `X-Powered-By`).

3. **Final code, fresh database, production mode:** a temporary PostgreSQL 17
   was started, then:
   - `prisma migrate deploy` and `npm run db:seed` (Super Admin created);
   - `npm run db:seed:demo` created the demo branch, 2 services, 3 plans and
     3 logins; running it again printed "nothing changed"; with
     `NODE_ENV=production` it refused to run;
   - the API was started with `node dist/server.js` and `NODE_ENV=production`;
   - the smoke test ran against it;
   - the three demo logins signed in (200, with the expected roles).

All three runs: **37 / 37 checks passed**. The checks, in order:

1. **Set-up:** readiness; super-admin login; create a branch, service, plan,
   branch admin and engineer.
2. **Customer sign-up:** the branch is listed publicly; the customer registers
   (an injected `role: SUPER_ADMIN` is ignored), adds an address and buys a plan,
   which creates a PENDING subscription and an OPEN invoice.
3. **Payment:**
   - checkout returns 201; the same key again returns 200 with the same payment;
   - the mock provider sends **3 identical signed webhooks**: 1 is processed and
     2 are duplicates;
   - the invoice is PAID by exactly one payment, with no refund flag, and the
     subscription is still PENDING.
4. **Installation:**
   - the purchase created attempt #1;
   - a second open job is refused (409);
   - the engineer is assigned;
   - a cancel with an old version is refused (409, optimistic lock).
5. **Engineer sync:** the engineer pulls their jobs and syncs **two offline updates
   in one batch** (start, complete with `dependsOnKey`). Both are applied and the
   subscription becomes **ACTIVE (automatic)** with a 12-month term. Re-sending
   the batch is a replay, so nothing is applied twice.
6. **Security:**
   - a customer cannot list payments (403);
   - an engineer cannot read subscriptions (403);
   - a request without a token gets 401;
   - a forged webhook signature gets 401.
7. **Audit:** the audit trail contains `subscription.purchased` and
   `subscription.activated`.

Writing this test exposed a mistake **in the test**, not in the application. It
first tried to create the installation job by hand, and the API correctly answered
409: purchase already creates attempt #1 (assumption A8). The test was corrected
to check for that job instead.

## 6. What was not verified

- **Docker on a developer machine:** the development machine has no Docker.
  The images and the Compose stack were built and started only in GitHub
  Actions on Linux (section 7), not with Docker Desktop on Windows or macOS.
- **No browser automation (e.g. Playwright):** the screens were checked by
  TypeScript, by the component tests above, and by the production build.
  Visual layout on real phones was **not** tested.
- **The service worker** (opening the app offline) was tested in a simulated
  worker environment, and its asset pattern was checked against the real built
  `index.html`. It has **not** been tried in a real browser in airplane mode.
- **Frontend code coverage** was not measured (`@vitest/coverage-v8` is not installed).
- **Load / performance testing** was not done.

## 7. Continuous integration (GitHub Actions)

The first CI run,
[run #1](https://github.com/pooja9516/subscription-field-service-platform/actions/runs/47653325221)
on commit `4e73277` (6 December 2026), **passed all three jobs** in 3 min 30 s:

| Job | What it ran | Result | Time |
|-----|-------------|--------|-----:|
| backend | `npm ci`, Prisma validate and generate, typecheck, all tests with coverage on a PostgreSQL 17 service container, production build, check that `docs/openapi.json` is up to date | passed | 1 m 36 s |
| frontend | `npm ci`, typecheck, tests, production build | passed | 27 s |
| e2e | built both Docker images, started the whole Compose stack (database, migrations, Super Admin and demo data, API, nginx), ran the 37-check smoke test through nginx, signed in as the demo customer, loaded a deep link of the single-page app | passed | 1 m 49 s |

This is the first time the Docker images and the Compose stack were built and
started; they worked without changes.

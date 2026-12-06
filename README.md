# Subscription & Field Service Management Platform

[![CI](https://github.com/pooja9516/subscription-field-service-platform/actions/workflows/ci.yml/badge.svg)](https://github.com/pooja9516/subscription-field-service-platform/actions/workflows/ci.yml)

A full-stack platform for a subscription-based service business, such as an internet, cable or security-system provider:

- **customers** buy service plans for their addresses and pay online,
- **office staff** manage customers, subscriptions, payments and installation jobs,
- **field engineers** complete installations on site, even without internet access.

A subscription becomes **active only after payment is confirmed and installation is completed**. The only exception is an audited override approved by an administrator.

> **Project status:** feature-complete. All phases 0–10 are done. The [Deliverables Checklist](#deliverables-checklist) shows where each deliverable lives. Anything not finished, or only verified partly, is listed openly under [Known Limitations](#known-limitations).
>
> **Quick start:** `cp .env.example .env` (fill in the placeholders), then `docker compose up --build`, and open http://localhost:8080. To try the full flow straight away, also set `ENABLE_PAYMENT_SIMULATOR=true` and `SEED_DEMO_DATA=true` in `.env` (see [Demo data](#demo-data)). See [Getting Started](#getting-started).

---

## Table of Contents

1. [Problem Statement](#problem-statement)
2. [Proposed Solution](#proposed-solution)
3. [User Roles](#user-roles)
4. [Core Business Rules](#core-business-rules)
5. [Assumptions](#assumptions)
6. [Out of Scope](#out-of-scope)
7. [Technology Choices](#technology-choices)
8. [Project Structure](#project-structure)
9. [Deliverables Checklist](#deliverables-checklist)
10. [Development Progress](#development-progress)
11. [Getting Started](#getting-started)
12. [Using the Application](#using-the-application)
13. [Testing](#testing)
14. [Error Handling Strategy](#error-handling-strategy)
15. [Security Summary](#security-summary)
16. [Known Limitations](#known-limitations)
17. [Future Improvements](#future-improvements)
18. [Use of AI Tools](#use-of-ai-tools)

---

## Problem Statement

A service company sells subscription plans (for example "Fiber 100 Mbps – 12 months"). Delivering a subscription involves three parties and two independent events:

1. The **customer** chooses a plan for one of their addresses and pays.
2. The **payment provider** confirms the payment asynchronously through webhooks. These calls can arrive **late, more than once, or forged**.
3. A **field engineer** installs the service on site, often **without network connectivity**. Meanwhile, the office may reassign or cancel the same job.

The system must combine these unreliable, concurrent events into a **correct and auditable** subscription state:

| Risk | Example | Consequence if unhandled |
|------|---------|--------------------------|
| Duplicate webhook | Provider retries `payment.succeeded` 3 times | Customer is charged or credited three times |
| Forged webhook | Attacker posts a fake "paid" event | Service is activated for free |
| Amount mismatch | Invoice ₹6,000, provider reports ₹60 | Underpaid subscription is activated |
| Delayed callback | Payment succeeds after the subscription was cancelled | Money is taken but nobody notices |
| Stale offline update | Engineer marks a job "completed" offline after the office cancelled it | A cancelled job is silently revived |
| Plan price change | Admin raises a plan's price from ₹6,000 to ₹7,000 | Existing customers' contracts change retroactively |
| Concurrent completion | Payment webhook and installation sync arrive at the same moment | The subscription is never activated, or is activated twice |

## Proposed Solution

A web application built from three main parts:

```
┌──────────────────────┐      HTTPS/JSON      ┌───────────────────────────┐      SQL      ┌──────────────┐
│ React SPA            │ ───────────────────▶ │ Express REST API          │ ────────────▶ │ PostgreSQL   │
│ customer / office /  │ ◀─────────────────── │ auth · RBAC · validation  │ ◀──────────── │ constraints, │
│ engineer (offline    │                      │ business services         │               │ transactions │
│ queue in IndexedDB)  │                      └───────────────────────────┘               └──────────────┘
└──────────────────────┘                                   ▲
                                                           │ signed webhooks (HMAC)
                                              ┌───────────────────────────┐
                                              │ Payment provider (mock,   │
                                              │ behind PaymentProvider    │
                                              │ interface)                │
                                              └───────────────────────────┘
```

Detailed architecture, workflow and state diagrams, with explanations, are in **[docs/architecture.md](docs/architecture.md)**.

**Key design techniques** (each one is explained in detail when it is built):

| Technique | Where it is used | What it guarantees |
|-----------|------------------|--------------------|
| **Plan snapshot** | Subscription stores the plan name, price, currency, duration and terms at purchase time | Later plan edits never change existing contracts |
| **Idempotency via unique constraints** | `provider_event_id`, `provider_payment_id`, offline-update `idempotency_key` | Retried or duplicated requests are processed exactly once |
| **HMAC signature verification** | Payment webhook endpoint (raw body, timing-safe comparison) | Forged webhooks are rejected |
| **Amount & currency validation** | Webhook processing compares the reported amount against the invoice | Under- or over-payments are never marked as paid |
| **Optimistic concurrency (versioning)** | Installation jobs carry a `version` number, and offline updates send the `base_version` they were made from | Stale offline updates cannot overwrite newer office changes |
| **State machines** | Allowed status transitions for subscriptions, invoices and jobs | Illegal transitions (for example `cancelled → active`) are impossible |
| **Database transactions + row locking** | Payment recording, activation, sync | Multi-step changes are all-or-nothing, and races are serialized |
| **Audit log** | Payments, status changes, assignments, overrides | Every important change records who, what, when and why |
| **Integer money** | All amounts are stored in minor units (paise) | No floating-point rounding errors |

## User Roles

| Role | Scope | Main capabilities |
|------|-------|-------------------|
| **Super Admin** | All branches | Manage branches, staff, services and plans. **Approves activation overrides.** Sees everything. |
| **Branch Admin / Office Staff** | Own branch | Manage customers, addresses, subscriptions, invoices and installation jobs. Assign engineers. Cancel jobs. Can *request* an override. |
| **Field Engineer** | Own assigned jobs | View assigned jobs. Submit status updates (online or offline). |
| **Customer** | Own data | Manage own profile and addresses. Browse plans. Purchase and pay. Request installation dates. View own subscriptions and invoices. |

All permissions are enforced **on the backend**. The frontend only hides what a user cannot use. The full permission matrix is in **[docs/rbac.md](docs/rbac.md)**.

## Core Business Rules

1. **Ownership integrity:** a subscription links exactly one customer, one *of that customer's* addresses, and one plan.
2. **Immutable snapshot:** a subscription's purchased terms never change after purchase.
3. **No duplicate service at one address:** an address can have at most one *pending or active* subscription per service.
4. **Activation rule:** `pending → active` only when **invoice is paid AND installation is completed**. Whichever happens last triggers activation.
5. **Override rule:** only a Super Admin can activate without meeting rule 4. A reason is mandatory, and the approver and timestamp are recorded. Four-eyes principle: an admin cannot approve their own request.
6. **Payment acceptance:** a payment marks an invoice as paid only if the webhook signature is valid, the amount and currency match the invoice, and the event has not been processed before.
7. **Exactly-once payment recording:** one provider transaction maps to at most one payment record.
8. **Late payments:** a successful payment for a cancelled or expired subscription is recorded but does **not** activate it. It is flagged for refund review.
9. **Office wins conflicts:** an engineer update made from an outdated job version is rejected with the current server state. Updates to cancelled jobs are always rejected.
10. **Valid transitions only:** statuses change only through defined state-machine transitions.
11. **Auditability:** payment events, status changes, assignments and overrides are written to an append-only audit log.

## Assumptions

The original assignment left these points open. Each assumption below is a decision made for this solution.

| # | Topic | Assumption |
|---|-------|-----------|
| A1 | Branches | The company operates several branches. Each customer, office-staff member and engineer belongs to one branch. Branch Admins and Engineers only access data in their branch. The Super Admin has no branch restriction. |
| A2 | Billing model | One invoice is created per subscription purchase and paid **upfront for the full term**. There is no automatic recurring billing. |
| A3 | Override authority | Only a **Super Admin** can approve an activation override. |
| A4 | Currency | A single currency, **INR**, stored as integer **paise**. The currency is still stored and validated on every invoice and payment. |
| A5 | Payment provider | A **mock provider** implements a `PaymentProvider` interface. It signs webhooks with HMAC-SHA256 in the same way real providers (Stripe, Razorpay) do, so a real provider can be added later without changing business logic. A demo endpoint simulates provider outcomes (success, failure, duplicate, delay). |
| A6 | Customer accounts | Customers can self-register, and office staff can also create customer records. A customer record can exist without a login account. |
| A7 | Multiple services | A customer may hold many subscriptions: different services at the same address, or the same service at different addresses (see rule 3). |
| A8 | Installation jobs | A job is created automatically when a subscription is purchased, using the customer's preferred date. Office staff assign an engineer. A **failed** job is kept for history, and the office creates a new attempt. Only one open job is allowed per subscription. |
| A9 | Subscription dates | `start_date` = activation time and `end_date` = `start_date` + plan duration. A subscription past its `end_date` stays `ACTIVE` until the maintenance endpoint `POST /subscriptions/expire-due` (Super Admin) marks it `EXPIRED`; a scheduler (for example a daily cron job) is expected to call it. There is no built-in background worker. |
| A10 | Offline conflict policy | Each offline update carries a client-generated `idempotency_key` (UUID) and the job `base_version`. Same key → the original result is returned. Outdated version or cancelled job → `409 Conflict` with the latest job state, and the conflict is logged. |
| A11 | Cancellation & refunds | Cancellation is recorded and audited. Paid cancellations are flagged *refund required*. Executing refunds is out of scope. |
| A12 | Engineer client | A responsive web app with an offline queue (IndexedDB + online/offline detection). There is no native mobile app. |

## Out of Scope

These are deliberately excluded and will be listed again under *Known Limitations*:

- Real payment gateway integration (the provider abstraction makes it pluggable)
- Recurring/automatic billing, renewals, proration
- Taxes, discounts, coupons
- Refund execution
- Email/SMS/push notifications
- Photo or document uploads from engineers
- Route optimisation and calendar-based engineer capacity planning

## Technology Choices

| Layer | Choice | Reason |
|-------|--------|--------|
| Frontend | **React + TypeScript + Vite** | Component model suits three role-based UIs. Vite gives fast builds. Types are shared in style with the backend. |
| Styling | **Tailwind CSS** | Responsive layouts quickly, with no separate CSS architecture to maintain. |
| Offline storage | **IndexedDB** (in the browser) | Survives page reloads and stores structured queued updates. `localStorage` is too small and synchronous. |
| Backend | **Node.js + Express + TypeScript** | Mature, minimal, well-understood. TypeScript catches contract errors at compile time. |
| API style | **REST + JSON** | Simple resource model. Easy to document with OpenAPI and to test with Supertest. |
| Database | **PostgreSQL** | ACID transactions, row-level locking (`SELECT … FOR UPDATE`), foreign keys, unique, partial-unique and check constraints. All are essential for payment and sync correctness. |
| ORM | **Prisma 6** (6.19.3, chosen because Prisma 7 requires Node ≥ 20.19) | Type-safe queries, versioned migrations, interactive transactions. Raw SQL can still be used where Prisma cannot express a constraint. |
| Validation | **Zod** | One schema provides runtime validation and TypeScript types. |
| Auth | **JWT (access token) + bcrypt** | Stateless authentication that scales horizontally. bcrypt is a slow, salted hash designed for passwords. |
| Logging | **Pino** | Structured JSON logs with built-in redaction of sensitive fields. |
| Testing | **Jest + Supertest** against a real PostgreSQL test database | Constraints, transactions and locking cannot be tested properly with mocks. |
| API docs | **OpenAPI 3 + Swagger UI** | Industry standard, interactive, and can be checked against the implementation. |
| Diagrams | **Mermaid + Draw.io** | Mermaid is text-based and diff-friendly, and renders on GitHub. Draw.io files are editable visually. |
| Delivery | **Docker, Docker Compose, GitHub Actions** | The same environment on every machine. CI runs type-checks, tests and builds on every push. |

## Project Structure

```
.
├── README.md                     # This document
├── .env.example                  # Settings for docker compose (placeholders only)
├── docker-compose.yml            # db + migrate/seed + backend + frontend (nginx)
├── .github/workflows/ci.yml      # backend, frontend and end-to-end (Docker) jobs
├── docs/
│   ├── architecture.md           # architecture, workflows, offline-sync design
│   ├── database.md               # schema, relationships, constraints, indexes
│   ├── rbac.md                   # full permission matrix
│   ├── test-report.md            # results of real test runs
│   ├── openapi.json              # exported OpenAPI 3.1 document (generated)
│   └── diagrams/                 # *.mmd (Mermaid) and *.drawio sources
│       └── exports/              # rendered SVG and PNG of every Mermaid diagram
├── backend/
│   ├── prisma/                   # schema.prisma, migrations/, seed.ts, seed-demo.ts
│   ├── src/
│   │   ├── app.ts                # Express app (no listen, so tests can import it)
│   │   ├── server.ts             # process entry point, graceful shutdown
│   │   ├── config/               # typed, validated environment config
│   │   ├── lib/                  # Prisma client, logger, errors, JWT, passwords
│   │   ├── middleware/           # auth, RBAC, validation, error handler
│   │   ├── modules/<module>/     # routes · controller · service · schemas
│   │   └── docs/openapi.ts       # OpenAPI document generated from the Zod schemas
│   ├── scripts/                  # export-openapi.ts, smoke-test.ts (end-to-end)
│   ├── tests/                    # unit/ + integration/ (real PostgreSQL)
│   ├── Dockerfile
│   └── .env.example
└── frontend/
    ├── src/
    │   ├── api/                  # typed fetch client + response types
    │   ├── auth/                 # session (token + profile)
    │   ├── components/           # layout, UI building blocks
    │   ├── offline/              # outbox logic, IndexedDB store, sync engine, React hook
    │   ├── pages/                # customer/, office/, engineer/ screens
    │   └── test/                 # test setup, fixtures, fake sync server
    ├── nginx.conf                # SPA routing + /api proxy (Docker)
    ├── Dockerfile
    └── .env.example
```

**Backend module pattern:** each module follows `routes → controller → service → Prisma`:

- **routes:** URL, HTTP method, and the auth, RBAC and validation middleware.
- **controller:** thin layer that reads the request, calls the service, and sends the response.
- **service:** all business rules and transactions, with no Express objects, so it is unit-testable.
- **schemas:** Zod request schemas.

## Deliverables Checklist

| # | Deliverable | Location | Phase | Status |
|---|-------------|----------|-------|--------|
| 1 | Solution overview & assumptions | `README.md` | 1 | Done |
| 2a | System architecture diagram | `docs/diagrams/01-*`, [`docs/architecture.md`](docs/architecture.md) | 2 | Done |
| 2b | Payment workflow diagram | `docs/diagrams/02-*` | 2 | Done |
| 2c | Subscription activation workflow | `docs/diagrams/03-*` | 2 | Done |
| 2d | Installation & offline sync workflow | `docs/diagrams/04-*` | 2 | Done |
| 2e | State machine diagrams (subscription, job, invoice/payment) | `docs/diagrams/05-*` – `07-*` | 2 | Done |
| 2f | Editable sources: Mermaid (all) + Draw.io (architecture) | `docs/diagrams/` | 2 | Done |
| 2g | Exported images (SVG and PNG of all 8 diagrams) | [`docs/diagrams/exports/`](docs/diagrams/exports/) | 2 | Done |
| 3a | ER diagram (editable Mermaid + exported image) | `docs/diagrams/08-er-diagram.mmd`, `docs/diagrams/exports/08-er-diagram.svg` | 3 | Done |
| 3b | Prisma schema + migrations | `backend/prisma/` | 3 | Done |
| 3c | PostgreSQL schema (SQL) | `backend/prisma/migrations/*/migration.sql` | 3 | Done |
| 3d | Relationships, constraints & indexes explained | [`docs/database.md`](docs/database.md) | 3 | Done |
| 4 | OpenAPI spec + Swagger UI | `backend/src/docs/openapi.ts`, [`docs/openapi.json`](docs/openapi.json), served at `/api/docs` | 7 | Done (41 paths, 58 operations; a contract test checks it against the real routes) |
| 5a | Backend (Express + TS + Prisma) | `backend/` | 4–5 | Done (12 modules) |
| 5b | Frontend (React + TS + Vite + Tailwind) | `frontend/` | 6 | Done (customer, office and offline-capable engineer screens) |
| 5c | Automated tests | `backend/tests/`, `frontend/src/**/*.test.ts(x)`, `backend/scripts/smoke-test.ts` | 5, 8 | Done (285 backend + 43 frontend tests, 37-check end-to-end smoke test) |
| 6a | Dockerfiles (backend, frontend) | `backend/Dockerfile`, `frontend/Dockerfile` | 9 | Done (images built in CI) |
| 6b | Docker Compose with PostgreSQL | `docker-compose.yml` | 9 | Done (whole stack started in CI, smoke test passed) |
| 6c | Environment variable examples | `.env.example`, `backend/.env.example`, `frontend/.env.example` | 4, 6, 9 | Done (placeholders only) |
| 6d | GitHub Actions CI | `.github/workflows/ci.yml` | 9 | Done ([first run](https://github.com/pooja9516/subscription-field-service-platform/actions/runs/47653325221): backend, frontend and e2e all passed) |
| 6e | Setup & deployment instructions | [Getting Started](#getting-started) | 9 | Done |
| 7a | Test report (from real test runs) | [`docs/test-report.md`](docs/test-report.md) | 8 | Done |
| 7b | Error-handling strategy | [Error Handling Strategy](#error-handling-strategy) | 4, 10 | Done |
| 7c | Known limitations & future improvements | [Known Limitations](#known-limitations), [Future Improvements](#future-improvements) | 10 | Done |

## Development Progress

| Phase | Description | Status |
|-------|-------------|--------|
| 0 | Requirements analysis | Complete |
| 1 | Planning & documentation | Complete |
| 2 | System architecture & workflow diagrams | Complete (sources and exported images) |
| 3 | Database design | Complete (verified on PostgreSQL 17) |
| 4 | Backend foundation | Complete (40 tests passing) |
| 5 | Backend business modules (12 modules) | Done: 12/12 (auth & users, branches & roles, customers & addresses, services & plans, subscriptions, invoices & payments, payment webhooks, installation jobs, engineer assignment & status updates, offline sync, activation rules & overrides, audit logs) |
| 6 | Frontend | Complete (typecheck, 37 tests and production build pass) |
| 7 | API documentation | Complete (OpenAPI generated from the Zod schemas, Swagger UI) |
| 8 | Testing & edge cases | Complete ([test report](docs/test-report.md)) |
| 9 | Docker & CI/CD | Complete (images built and Compose stack tested in GitHub Actions) |
| 10 | Final review & submission | Complete |

## Getting Started

### Option A: Docker (recommended)

**Prerequisite:** Docker with Compose v2.

```bash
cp .env.example .env      # replace EVERY placeholder (generate secrets as shown in the file)
docker compose up --build
```

| URL | What |
|-----|------|
| http://localhost:8080 | Web app (nginx serves the app and proxies `/api`) |
| http://localhost:8080/api/docs | Swagger UI |
| http://localhost:8080/api/v1/health/ready | Readiness (checks the database) |

Startup order:

1. `db` starts and passes its health check.
2. `migrate` applies the migrations, creates the first Super Admin from
   `SEED_SUPER_ADMIN_*`, then exits.
3. `backend` starts and becomes healthy.
4. `frontend` starts.

The database is not published to the host.

There is no real payment provider, so **payments can only be completed with the
simulator**: set `ENABLE_PAYMENT_SIMULATOR=true` in `.env` (demo only; it
switches on both the API endpoint and the *Succeed / Fail / Wrong amount*
buttons). With it off, a subscription can still be activated through an
approved override.

### Demo data

A fresh database only has the Super Admin. To get a ready-made branch,
catalogue and one login per role, set these in `.env` before the first
`docker compose up` (or run `npm run db:seed:demo` in `backend/` later):

```
SEED_DEMO_DATA=true
SEED_DEMO_PASSWORD=<12+ characters with a letter and a number>
```

| Login | Role | Notes |
|-------|------|-------|
| `SEED_SUPER_ADMIN_EMAIL` | Super Admin | Your own password from `.env` |
| `branch.admin@demo.example.com` | Branch Admin | Branch *Bengaluru (BLR)* |
| `engineer@demo.example.com` | Field Engineer | Branch *Bengaluru (BLR)* |
| `customer@demo.example.com` | Customer | Two addresses (Home, Office) |

The three demo logins use `SEED_DEMO_PASSWORD`. The catalogue has two services
(Fibre Internet, Water Purifier) and three plans. No subscriptions are created:
buying, paying and installing is the flow to try. Running the seed again changes
nothing. It refuses to run with `NODE_ENV=production`; never load demo data into
a real database.

`docker compose down` stops the stack and keeps the data. `docker compose down -v`
also deletes the database volume.

### Option B: run locally with Node (development)

**Prerequisites:**

- Node.js 20.17 or newer.
- PostgreSQL 13+ for running the API. The **tests** don't need it: they start
  a temporary embedded PostgreSQL.

```bash
# API
cd backend
npm install
cp .env.example .env          # set DATABASE_URL, JWT_SECRET, PAYMENT_WEBHOOK_SECRET, SEED_SUPER_ADMIN_*
npx prisma migrate deploy     # create the schema
npm run db:seed               # first Super Admin (idempotent)
npm run db:seed:demo          # optional demo branch, catalogue and logins (needs SEED_DEMO_PASSWORD)
npm run dev                   # http://localhost:4000/api/v1/health, docs at /api/docs

# Web app (second terminal)
cd frontend
npm install
cp .env.example .env.local    # optional; defaults work with the API on port 4000
npm run dev                   # http://localhost:5173 (proxies /api to the API)
```

**Backend commands**

| Command | Purpose |
|---------|---------|
| `npm run dev` | Start with auto-reload (tsx) |
| `npm run build` / `npm start` | Compile to `dist/` and run the compiled server |
| `npm run typecheck` | TypeScript check without emitting |
| `npm test` | All tests (unit + integration) |
| `npm run test:unit` | Fast tests, no database |
| `npm run test:integration` | Real PostgreSQL: uses `TEST_DATABASE_URL` if set, otherwise starts a temporary embedded PostgreSQL |
| `npm run test:coverage` | All tests with a coverage report |
| `npm run db:seed` | Create the first Super Admin from the `SEED_SUPER_ADMIN_*` variables (idempotent) |
| `npm run db:seed:demo` | Optional [demo data](#demo-data) (idempotent; refuses `NODE_ENV=production`) |
| `npm run docs:openapi` | Regenerate `docs/openapi.json` from the code |
| `npm run smoke` | End-to-end smoke test against a running stack (see [Testing](#testing)) |

**Frontend commands:** `npm run dev`, `npm run build`, `npm run preview`,
`npm run typecheck`, `npm test`.

### Deployment notes

- Put the stack behind HTTPS (a load balancer or reverse proxy). JWTs and
  passwords must never travel over plain HTTP.
- Set `TRUST_PROXY` to the number of proxies in front of the API. The login rate
  limiter uses the client IP.
- Keep `ENABLE_PAYMENT_SIMULATOR=false` in production.
- Migrations run with `prisma migrate deploy` (the `migrate` service). They are
  forward-only, so take a database backup before deploying a new version.

## Using the Application

A first walk-through after a fresh start:

1. **Super Admin** signs in with the seeded account, then opens **Branches &
   catalogue** to create a branch, a service and a plan. Under **Staff**, they
   create a Branch Admin and a Field Engineer for that branch. (With
   [demo data](#demo-data) this is already done; skip to step 3 and sign in as
   the demo customer.)
2. **Customer** chooses *Create an account*, picks the branch, adds an address
   (**My details**), then **Buy a plan**. This creates a *pending* subscription,
   its invoice, and installation attempt #1.
3. **Customer** opens the subscription and presses **Pay now**. With the
   simulator enabled, the *Succeed / Fail / Wrong amount* buttons make the mock
   provider send real signed webhooks. Up to 5 identical deliveries can be sent,
   to see duplicate handling.
4. **Branch Admin** opens **Installation jobs**, chooses *Unassigned only*, then
   **Manage**: picks the engineer and a time.
5. **Field Engineer** opens **My jobs** on a phone, then **Start job** and **Mark
   completed**. This works **offline**:
   - every tap is saved on the device and shown as *Not sent yet*;
   - it is sent automatically when the connection comes back;
   - if the office changed the job meanwhile, the engineer sees it under *Needs
     your attention*.
6. The subscription becomes **active** as soon as the invoice is paid **and** the
   installation is completed. Either one can come last.
7. **Overrides:** a Branch Admin can request activation without payment or
   installation from the subscription page. A Super Admin approves or rejects it
   under **Overrides**. Nobody can decide on their own request (four-eyes rule),
   so a Super Admin's own request needs a second Super Admin.
8. **Plan snapshot:** as Super Admin, **Edit** a plan's price under **Branches &
   catalogue**. New purchases use the new price; the subscription bought in
   step 2 keeps the price it was bought at.
9. **Editing data:** customers and office staff can edit contact details and
   addresses. Once a subscription uses an address, only its label can change.
   Every user can change their password under **Account**.
10. Every step appears in the **Audit log**.

## Testing

Full results, coverage, race tests and mutation checks are in
**[docs/test-report.md](docs/test-report.md)**.

| What | Command | Last result |
|------|---------|-------------|
| Backend unit + integration (real PostgreSQL) | `cd backend && npm test` | 285 / 285 passed |
| Frontend (offline logic, IndexedDB, service worker, screens) | `cd frontend && npm test` | 43 / 43 passed |
| End-to-end smoke test (whole business flow over HTTP) | `cd backend && SMOKE_BASE_URL=http://localhost:8080/api/v1 SMOKE_ADMIN_EMAIL=… SMOKE_ADMIN_PASSWORD=… npm run smoke` | 37 / 37 checks passed |

The smoke test needs `ENABLE_PAYMENT_SIMULATOR=true` on the API. It creates its
own uniquely named data, so it can be run again and again. CI runs it against
the Docker Compose stack.

## Error Handling Strategy

Every error leaves the API in one shape:

```json
{ "error": { "code": "CONFLICT", "message": "…", "details": { }, "requestId": "4f1c…" } }
```

| Status | Code | When |
|--------|------|------|
| 400 | `VALIDATION_ERROR` | Body, query or params fail the Zod schema. `details` lists every field with its location. |
| 400 | `BAD_REQUEST` | Malformed JSON |
| 401 | `UNAUTHENTICATED` | Missing, invalid or expired token, or deactivated user. The reason is never revealed. |
| 403 | `FORBIDDEN` | Authenticated, but the role is not allowed |
| 404 | `NOT_FOUND` | Missing, **or outside the caller's scope** (so the record's existence is not revealed) |
| 409 | `CONFLICT` | Duplicate, stale version, or wrong current status |
| 413 | `PAYLOAD_TOO_LARGE` | Body over 100 KB |
| 422 | `BUSINESS_RULE_VIOLATION` | Valid request that breaks a business rule |
| 503 | `SERVICE_UNAVAILABLE` | Readiness check: database unreachable |
| 500 | `INTERNAL_ERROR` | Unexpected error. Logged with its stack, but the client only gets a generic message and the `requestId`. |

Services throw typed errors (`src/lib/errors.ts`), and one handler (`src/middleware/error-handler.ts`) converts them. The `requestId` is also sent in the `X-Request-Id` header and appears in every log line, so a user's error report can be matched to the server logs.

**In the web app**, every API error becomes a typed `ApiError` (status, code,
message, details, requestId):

- **Validation errors** are shown next to the matching form field.
- **409 conflicts** show the server's message (for example "the job was changed
  by someone else") instead of overwriting.
- **5xx errors** show the `requestId` as a reference.
- **A network failure** is recognised as *offline*. On the engineer screen it is
  not an error at all: the update stays in the outbox and is sent later.
- **A 401 on a signed-in request** ends the session. A failed login does not.

## Security Summary

| Threat | Protection |
|--------|------------|
| Stolen or guessed passwords | bcrypt (cost 12). Password policy (8+ characters, a letter and a digit, at most 72 bytes). Login rate limit per IP + email. The same error for "no such user" and "wrong password". |
| Forged or tampered tokens | JWT signed with HS256 only (algorithm pinned, so `alg:none` is refused). Issuer, audience and expiry are checked. The user is re-loaded on every request, so a deactivated user is locked out at once. |
| Privilege escalation | RBAC on every route, plus **data scoping** in the services: a Branch Admin or Engineer asking for another branch's record gets 404. Registration can only create customers (an injected `role` is ignored). |
| Forged payment webhooks | HMAC-SHA256 over `timestamp.rawBody`, timing-safe comparison, 5-minute replay window. The raw body is verified before JSON parsing. |
| Duplicate or replayed events | Unique constraints (event id, provider payment id, idempotency keys) plus stored outcomes that are replayed. |
| Wrong amounts | Amount and currency always come from the invoice in the database, never from the client. A webhook with a mismatching amount never marks the invoice paid. |
| Injection | Prisma parameterised queries; the few raw SQL locks use tagged templates. Zod validates every body, query and params (`.strict()` where extra fields would be dangerous). |
| Data leaks | Responses use explicit `select`s (never a password hash). Logs redact passwords, tokens and signatures. 500 errors hide internals. |
| Tampering with history | The audit log is append-only: a database trigger refuses UPDATE and DELETE. |
| Secrets in the repository | Only `.env.example` files with placeholders are committed. `.env` is ignored. The API refuses to start with missing or short secrets. CI generates random secrets for each run. |
| Container hardening | The backend runs as the non-root `node` user with production dependencies only. The database is not published to the host. |

## Known Limitations

Honest list of what is missing, simplified or not verified:

**Not verified**

- **Docker was only run in CI.** The development machine has no Docker, so the
  images and the Compose stack have been built and started only by GitHub
  Actions (Linux), not on Windows or macOS with Docker Desktop. Details are in
  [docs/test-report.md](docs/test-report.md#6-what-was-not-verified).
- **No browser automation:** screens are covered by component tests, TypeScript
  and the build, but not by Playwright or Cypress. They were not checked on real
  phones. The service worker was tested in a simulated environment only.

**Security trade-offs**

- The access token is kept in `localStorage`, so an engineer who reloads the app
  offline stays signed in. An XSS bug could steal it. The token is short-lived
  (15 min), and React escapes output. An httpOnly cookie with CSRF protection
  would be stronger.
- There are **no refresh tokens**. The session ends after 15 minutes. An engineer
  who was offline longer must sign in again to sync, but queued updates are kept
  on the device and sent after signing in.
- **Tokens stay valid after a password change** until they expire (at most 15
  min). Deactivating a user takes effect immediately.
- The **login rate limiter is in memory**. It resets on restart and is not shared
  between several API instances (Redis would fix both).
- `npm audit` reports 4 *high* findings, all in tooling: the Prisma CLI's
  dependencies (`effect`, `deepmerge-ts`) and Jest's `glob`. The only offered fix
  is a breaking downgrade, so they are not fixed. The Prisma CLI is also in the
  runtime image, because `@prisma/client` lists it as a peer dependency.

**Functional simplifications**

- One upfront invoice, INR only, no taxes, discounts, renewals or recurring
  billing (assumptions A2 and A4).
- Refunds are only **flagged** for review, not executed (A11).
- Plans priced at ₹0 cannot be bought: checkout always needs a payment.
- If a subscription is cancelled while the customer is at the provider's
  checkout, the provider-side payment is left unused. If it later succeeds, it
  is recorded and flagged for refund.
- If an override-activated subscription has expired while its invoice was still
  open, a late payment is flagged for refund review instead of settling it.
- Subscriptions expire through a maintenance endpoint (`POST
  /subscriptions/expire-due`, Super Admin). There is no scheduler (A9).
- Delayed simulator deliveries are held in memory, so a restart loses them. This
  is demo-only.
- No ESLint/Prettier configuration. Strict TypeScript (`strict`, `noUnused*`,
  `noUncheckedIndexedAccess`) is the main static check.

## Future Improvements

1. **Real payment provider** (Razorpay/Stripe) behind the existing
   `PaymentProvider` interface, with refunds executed through the provider.
2. **Refresh tokens in httpOnly cookies** with rotation. Revoke sessions on
   password change.
3. **Shared rate limiting and job scheduling** (Redis plus a worker) for expiry,
   delayed webhooks and notifications.
4. **Notifications**: SMS or e-mail for appointment times, payment receipts and
   activation.
5. **Engineer app**: photo and signature capture (queued offline like status
   updates), background sync, push notifications, and map routing.
6. **Browser end-to-end tests** (Playwright) in CI, including an airplane-mode
   test of the engineer flow, plus frontend coverage and ESLint.
7. **Observability**: metrics (request rate, webhook failures, sync conflicts),
   tracing, and alerts on refund flags.
8. **Recurring billing and renewals**, taxes (GST) and invoice PDFs.

## Use of AI Tools

AI tools like Claude Code and ChatGPT were used to speed up development, assist
with coding, and prepare documentation. I analyzed the requirements, guided the
implementation, and reviewed the solutions to ensure they met the assignment
goals.

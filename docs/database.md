# Database Design

PostgreSQL 13+ (verified on 17), managed with Prisma 6 migrations.

| Artefact | Location |
|----------|----------|
| Prisma schema (source of truth) | [backend/prisma/schema.prisma](../backend/prisma/schema.prisma) |
| Migration 1: tables, keys, FKs, indexes (generated) | [20261204000000_init/migration.sql](../backend/prisma/migrations/20261204000000_init/migration.sql) |
| Migration 2: CHECKs, partial unique indexes, audit trigger (hand-written) | [20261204000100_integrity_constraints/migration.sql](../backend/prisma/migrations/20261204000100_integrity_constraints/migration.sql) |
| ER diagram (editable Mermaid) | [diagrams/08-er-diagram.mmd](diagrams/08-er-diagram.mmd) |

Together, the two migration files are the complete PostgreSQL schema.

---

## 1. ER Diagram

```mermaid
erDiagram
    BRANCHES ||--o{ USERS : "employs (staff, engineers)"
    BRANCHES ||--o{ CUSTOMERS : serves
    USERS |o--o| CUSTOMERS : "optional login for"
    CUSTOMERS ||--o{ ADDRESSES : has
    CUSTOMERS ||--o{ SUBSCRIPTIONS : owns
    ADDRESSES ||--o{ SUBSCRIPTIONS : "installed at"
    SERVICES ||--o{ PLANS : offers
    SERVICES ||--o{ SUBSCRIPTIONS : "of service"
    PLANS ||--o{ SUBSCRIPTIONS : "purchased as"
    SUBSCRIPTIONS ||--o| INVOICES : "billed by"
    INVOICES ||--o{ PAYMENTS : "checkout attempts"
    INVOICES |o--o| PAYMENTS : "settled by"
    PAYMENTS ||--o{ PAYMENT_EVENTS : "webhooks for"
    SUBSCRIPTIONS ||--o{ INSTALLATION_JOBS : "installed by (attempts)"
    USERS ||--o{ INSTALLATION_JOBS : "assigned engineer"
    INSTALLATION_JOBS ||--o{ INSTALLATION_UPDATES : receives
    USERS ||--o{ INSTALLATION_UPDATES : submits
    SUBSCRIPTIONS ||--o{ ACTIVATION_OVERRIDE_REQUESTS : "override requested for"
    ACTIVATION_OVERRIDE_REQUESTS |o--o| SUBSCRIPTIONS : "activated"
    USERS ||--o{ ACTIVATION_OVERRIDE_REQUESTS : "requests / decides"
    USERS ||--o{ AUDIT_LOGS : performs

    BRANCHES {
        uuid id PK
        varchar code UK
        varchar name
        boolean is_active
    }
    USERS {
        uuid id PK
        varchar email UK "lower-case CHECK"
        varchar password_hash "bcrypt"
        enum role "SUPER_ADMIN, BRANCH_ADMIN, FIELD_ENGINEER, CUSTOMER"
        uuid branch_id FK "required for staff and engineers (CHECK)"
        boolean is_active
    }
    CUSTOMERS {
        uuid id PK
        uuid branch_id FK
        uuid user_id FK, UK "nullable"
        varchar full_name
        varchar email
        varchar phone
    }
    ADDRESSES {
        uuid id PK
        uuid customer_id FK
        varchar label
        varchar line1
        varchar city
        varchar postal_code
        timestamptz archived_at "archive, never delete"
    }
    SERVICES {
        uuid id PK
        varchar code UK
        varchar name UK
    }
    PLANS {
        uuid id PK
        uuid service_id FK
        varchar code UK
        int price_minor "paise, CHECK >= 0"
        char currency "ISO 4217"
        int duration_months "CHECK > 0"
        text terms
    }
    SUBSCRIPTIONS {
        uuid id PK
        uuid customer_id FK
        uuid address_id FK "composite FK (address_id, customer_id)"
        uuid plan_id FK "composite FK (plan_id, service_id)"
        uuid service_id FK
        enum status "PENDING, ACTIVE, CANCELLED, EXPIRED"
        varchar plan_name_snapshot
        int price_minor_snapshot
        char currency_snapshot
        int duration_months_snapshot
        text terms_snapshot
        enum activation_type "AUTOMATIC, OVERRIDE"
        timestamptz start_date
        timestamptz end_date
        uuid override_request_id FK "composite FK to own request"
    }
    ACTIVATION_OVERRIDE_REQUESTS {
        uuid id PK
        uuid subscription_id FK
        enum status "PENDING, APPROVED, REJECTED"
        varchar reason "CHECK not blank"
        uuid requested_by_id FK
        uuid decided_by_id FK "approver"
        timestamptz decided_at
    }
    INVOICES {
        uuid id PK
        int number UK "INV-000123"
        uuid subscription_id FK, UK
        int amount_minor
        char currency
        enum status "OPEN, PAID, VOID"
        uuid paid_by_payment_id FK "composite FK to own payment"
    }
    PAYMENTS {
        uuid id PK
        uuid invoice_id FK
        varchar provider "UK with provider_payment_id"
        varchar provider_payment_id
        varchar idempotency_key "UK with invoice_id"
        enum status "PENDING, SUCCEEDED, FAILED, AMOUNT_MISMATCH"
        int amount_minor "expected"
        int reported_amount_minor "from webhook"
        boolean refund_required
    }
    PAYMENT_EVENTS {
        uuid id PK
        varchar provider "UK with provider_event_id"
        varchar provider_event_id
        varchar event_type
        uuid payment_id FK
        jsonb payload
        enum result "PROCESSED, IGNORED, FLAGGED"
    }
    INSTALLATION_JOBS {
        uuid id PK
        uuid subscription_id FK "UK with attempt_number"
        int attempt_number
        enum status "PENDING, ASSIGNED, IN_PROGRESS, COMPLETED, FAILED, CANCELLED"
        int version "optimistic concurrency"
        uuid assigned_engineer_id FK
        date preferred_date
    }
    INSTALLATION_UPDATES {
        uuid id PK
        uuid job_id FK
        uuid engineer_id FK "UK with idempotency_key"
        varchar idempotency_key
        varchar depends_on_key
        int base_version
        enum to_status
        enum outcome "APPLIED, CONFLICT, REJECTED"
        int resulting_version
    }
    AUDIT_LOGS {
        bigint id PK
        uuid actor_id FK "null = system"
        enum actor_role
        varchar action
        varchar entity_type
        varchar entity_id
        uuid branch_id
        jsonb metadata
        timestamptz created_at
    }
```

## 2. Tables

| Table | Purpose | Key relationships |
|-------|---------|-------------------|
| `branches` | Company branches (assumption A1) | Parent of staff users and customers |
| `users` | Login accounts for all four roles | Staff/engineers → branch. Optional 1:1 link to a customer. |
| `customers` | Customer profile, independent of login and addresses | → branch. Has many addresses and subscriptions. |
| `addresses` | Customer addresses, managed independently | → customer. Archived instead of deleted. |
| `services` | Service type, e.g. "Fiber Internet" | Has many plans |
| `plans` | The **current** offer: price, duration, terms | → service |
| `subscriptions` | A purchased plan for a customer at one address. Stores the **plan snapshot**. | → customer, address, plan, service |
| `activation_override_requests` | Exceptional activation: reason, requester, approver, time | → subscription, users |
| `invoices` | Amount the customer owes for a subscription | 1:1 with subscription |
| `payments` | One checkout attempt at the payment provider | → invoice |
| `payment_events` | Webhook inbox: one row per *unique* provider event | → payment |
| `installation_jobs` | One installation attempt, versioned | → subscription, assigned engineer |
| `installation_updates` | Every engineer update (online or offline) and its outcome | → job, engineer |
| `audit_logs` | Append-only history of important actions | → actor user |

**Normalisation.** The schema is in 3NF, with two deliberate exceptions:

1. **Subscription snapshot columns** copy plan data. This is a business requirement, not redundancy: the copy must *not* change when the plan changes.
2. **`subscriptions.service_id`** duplicates `plans.service_id`. It lets the database enforce "one live subscription per address per service". A composite foreign key `(plan_id, service_id) → plans(id, service_id)` guarantees the two values can never disagree.

## 3. Key Design Decisions

### 3.1 Plan snapshot
`plans` holds today's offer. `subscriptions` copies `plan name, service name, price, currency, duration, terms` at purchase. Raising the plan price later affects only new purchases. The invoice amount is taken from the snapshot, never from the live plan.

### 3.2 Ownership enforced by composite foreign keys
The most important integrity rule is *"a subscription's address must belong to the subscription's customer."* An ordinary FK on `address_id` would accept **any** address. Instead:

```sql
-- addresses has UNIQUE (id, customer_id)
FOREIGN KEY (address_id, customer_id) REFERENCES addresses (id, customer_id)
```

The database rejects a mismatched address even if application code has a bug. The same technique is used three more times:

| Composite FK | Guarantees |
|--------------|------------|
| `subscriptions (address_id, customer_id) → addresses (id, customer_id)` | Address belongs to the customer |
| `subscriptions (plan_id, service_id) → plans (id, service_id)` | Stored service matches the plan |
| `invoices (paid_by_payment_id, id) → payments (id, invoice_id)` | The settling payment belongs to *this* invoice |
| `subscriptions (override_request_id, id) → activation_override_requests (id, subscription_id)` | An override approved for subscription X cannot activate subscription Y |

### 3.3 Money
Amounts are `INTEGER` minor units (paise), with a 3-letter `currency` column (CHECK `^[A-Z]{3}$`). This avoids floating-point errors. A webhook's reported amount and currency are stored next to the expected ones (`reported_amount_minor`, `reported_currency`), so a mismatch can be investigated.

### 3.4 Idempotency by unique constraints
Duplicates are rejected **by the database**, so the protection holds across multiple API instances and server restarts:

| Duplicate scenario | Unique constraint |
|--------------------|-------------------|
| Provider re-delivers a webhook | `payment_events (provider, provider_event_id)` |
| Two payment rows for one provider transaction | `payments (provider, provider_payment_id)` |
| Customer double-clicks "Pay" | `payments (invoice_id, idempotency_key)` |
| Engineer app re-sends an offline update | `installation_updates (engineer_id, idempotency_key)` |
| Two invoices for one subscription | `invoices (subscription_id)` |

The service catches the unique violation (Prisma error `P2002`) and returns the original result.

### 3.5 Versioning for offline sync
`installation_jobs.version` starts at 1 and every change increments it. Writes use a conditional update:

```sql
UPDATE installation_jobs SET status = 'IN_PROGRESS', version = version + 1
WHERE id = $1 AND version = $baseVersion;   -- 0 rows updated ⇒ stale ⇒ conflict
```

`installation_updates` stores **every** attempted update, including conflicts and rejections, with `base_version`, `depends_on_key`, `outcome` and `resulting_version`. This gives the sync log and the audit trail for offline work. `client_recorded_at` (the device clock) is stored for information only and is never used for ordering.

### 3.6 Partial unique indexes (business rules as constraints)

| Index | Rule |
|-------|------|
| `subscriptions (address_id, service_id) WHERE status IN ('PENDING','ACTIVE')` | One *live* subscription per address per service. Cancelled/expired ones don't block a new purchase. |
| `installation_jobs (subscription_id) WHERE status IN ('PENDING','ASSIGNED','IN_PROGRESS')` | One *open* job per subscription. Failed/cancelled attempts stay for history. |
| `activation_override_requests (subscription_id) WHERE status = 'PENDING'` | One open override request per subscription |

### 3.7 CHECK constraints (state consistency)

| Table | Constraint | Meaning |
|-------|-----------|---------|
| users | `users_branch_by_role_chk` | Staff/engineers must have a branch. Super admins and customer logins must not. |
| users / customers | `*_email_lowercase_chk` | Emails stored lower-case, so `A@x.io` and `a@x.io` can't both exist |
| plans | price ≥ 0, duration > 0, currency format | Valid offers only |
| subscriptions | `subscriptions_activation_fields_chk` | ACTIVE/EXPIRED ⇒ activation type, activation time, start and end set |
| subscriptions | `subscriptions_override_link_chk` | Activation type OVERRIDE ⇔ an override request is linked |
| subscriptions | `subscriptions_date_order_chk` | end_date > start_date |
| subscriptions | `subscriptions_cancelled_fields_chk` | CANCELLED ⇒ cancelled_at set |
| override requests | `override_reason_not_blank_chk` | A reason is mandatory |
| override requests | `override_decision_fields_chk` | Decided ⇔ approver and decision time recorded |
| invoices | `invoices_paid_fields_chk` | PAID ⇔ paid_at and settling payment recorded |
| payments | `payments_succeeded_fields_chk`, `payments_refund_reason_chk` | Success has a time. A refund flag has a reason. |
| installation_jobs | `jobs_engineer_required_chk` | ASSIGNED/IN_PROGRESS/COMPLETED/FAILED ⇒ engineer set |
| installation_jobs | `jobs_*_fields_chk`, `jobs_version_positive_chk` | Completed/failed/cancelled carry their details. Version ≥ 1. |
| installation_updates | `updates_engineer_status_chk` | Engineers may only set IN_PROGRESS, COMPLETED or FAILED |
| installation_updates | `updates_applied_version_chk` | APPLIED ⇔ resulting_version recorded |

**Which rules are in the database, and which are in code?** CHECK constraints can only see one row. Rules that span rows or depend on who is acting stay in the service layer and are covered by tests (Phases 5 and 8). Examples: valid *transitions* (`COMPLETED → IN_PROGRESS` is not allowed), "only a Super Admin approves", and "the engineer belongs to the customer's branch".

### 3.8 Audit log is append-only
A trigger rejects every `UPDATE` and `DELETE` on `audit_logs` (SQLSTATE `42501`). Audit rows are written in the **same transaction** as the change they describe. `branch_id` is stored so Branch Admins can be shown only their branch's history. `audit_logs.id` is `BIGSERIAL`: it is a high-volume table and the IDs are never exposed in URLs.

### 3.9 Deletion policy
Every FK is `ON DELETE RESTRICT`. The only exceptions are nullable "created by / cancelled by" references, which use `SET NULL`. Business records are never hard-deleted:

- Addresses are archived (`archived_at`).
- Users, branches, services and plans are deactivated (`is_active = false`).
- Subscriptions and jobs move to terminal statuses.

This keeps payment and audit history intact.

### 3.10 Primary keys
UUIDs are generated by PostgreSQL (`gen_random_uuid()`). They are safe to expose in URLs (no guessable sequence), they can be generated before insert, and they merge cleanly across environments. Invoices also have a human-friendly sequential `number` (shown as `INV-000123`).

## 4. Indexes

Every unique constraint above is also an index. The extra indexes match the expected queries:

| Index | Query it serves |
|-------|-----------------|
| `users (branch_id, role)` | List engineers of a branch (assignment dropdown) |
| `customers (branch_id, created_at)` | Branch admin's customer list, newest first |
| `customers (email)` | Customer search |
| `addresses (customer_id)` | Addresses of a customer |
| `plans (service_id, is_active)` | Active plans of a service (catalogue page) |
| `subscriptions (customer_id, status)` | "My subscriptions", filtered by status |
| `subscriptions (address_id)` | Subscriptions at an address |
| `subscriptions (status, end_date)` | Expiry sweep: active subscriptions past end date |
| `invoices (status, created_at)` | Unpaid invoices list |
| `payments (invoice_id, status)` | Payments of an invoice |
| `payments (refund_required)` | Refund review queue |
| `payment_events (payment_id, received_at)` | Webhook history of a payment |
| `installation_jobs (assigned_engineer_id, status)` | **Engineer dashboard**: my open jobs |
| `installation_jobs (status, scheduled_at)` | Office scheduling board |
| `installation_updates (job_id, received_at)` | Sync history of a job |
| `audit_logs (entity_type, entity_id, created_at)` | History of one record |
| `audit_logs (actor_id, created_at)`, `(branch_id, created_at)` | Who did what, branch audit view |

PostgreSQL does not index foreign keys automatically. Each FK used in lookups is covered by one of the indexes above, either as the leading column of a composite or unique index.

## 5. Transactions and Locking

The schema provides the guarantees. The service layer uses them as follows (diagrams in [architecture.md](architecture.md)):

| Operation | Transaction contents | Locking |
|-----------|---------------------|---------|
| Purchase | subscription + invoice + installation job + audit | – (unique indexes catch races) |
| Webhook | payment_event insert (idempotency) + payment + invoice + activation + audit | `SELECT … FOR UPDATE` on subscription → invoice → payment |
| Offline update | installation_update + job (conditional on version) + activation + audit | subscription row, then job row |
| Override approval | request decision + subscription activation + audit | subscription row |

All flows lock the **subscription row first**. Using the same lock order everywhere prevents deadlocks, and it prevents the "payment and installation finish at the same moment" race.

## 6. Running Migrations

```bash
cd backend
cp .env.example .env              # set DATABASE_URL
npx prisma migrate deploy         # apply all migrations (CI / production / fresh DB)
npx prisma migrate dev            # development: create new migrations after schema changes
npx prisma migrate status         # show applied / pending migrations
```

**Rule for future migrations:** generated migrations must be reviewed before committing. Prisma does not model the CHECK constraints, partial indexes or trigger in migration 2. A drift check (below) confirmed that Prisma currently generates no statements that would drop them.

## 7. Verification (Phase 3)

The migrations were applied with `prisma migrate deploy` to a temporary PostgreSQL 17 instance. Then 41 SQL scenarios were run, each trying a valid or invalid write:

- **Result: 41/41 passed.** Every invalid write was rejected by the intended constraint, and every valid write was accepted.
- **Covered:** multiple addresses and subscriptions per customer, another customer's address, duplicate live subscription, plan/service mismatch, snapshot immutability after a price change, activation and override consistency, override for the wrong subscription, duplicate webhook event, duplicate provider payment, double-click checkout, invoice settled by another invoice's payment, duplicate offline update, invalid engineer status, users without the required branch, mixed-case email, negative price, and audit-log UPDATE/DELETE.
- **Drift check:** `prisma migrate diff --from-migrations … --to-schema-datamodel …` returned *"This is an empty migration"*. The schema and migrations are consistent.

These scenarios will become permanent Jest integration tests in Phases 5 and 8.

## 8. Limitations

- `INTEGER` paise caps a single amount at about ₹2.14 crore. That is enough for service plans. Switching to `BIGINT` is a one-line change if needed.
- One invoice per subscription (assumption A2). Renewals and recurring billing would need an invoice-per-billing-period model.
- Cross-row rules (status transitions, branch matching, override authority) are enforced in services, not the database.
- Expiry (`ACTIVE → EXPIRED`) is done by the maintenance endpoint `POST /subscriptions/expire-due`, which an external scheduler (for example a daily cron job) is expected to call. There is no DB-level scheduler.

# System Architecture

This document describes how the platform is structured and how its three critical workflows (payment, activation and offline installation sync) behave, including their failure cases.

**Diagram sources** (editable) are in [`diagrams/`](diagrams/):

| # | Diagram | Mermaid source | Draw.io |
|---|---------|----------------|---------|
| 1 | System architecture | [01-system-architecture.mmd](diagrams/01-system-architecture.mmd) | [01-system-architecture.drawio](diagrams/01-system-architecture.drawio) |
| 2 | Payment workflow | [02-payment-workflow.mmd](diagrams/02-payment-workflow.mmd) | – |
| 3 | Subscription activation | [03-subscription-activation.mmd](diagrams/03-subscription-activation.mmd) | – |
| 4 | Installation & offline sync | [04-installation-offline-sync.mmd](diagrams/04-installation-offline-sync.mmd) | – |
| 5 | Subscription states | [05-subscription-states.mmd](diagrams/05-subscription-states.mmd) | – |
| 6 | Installation job states | [06-installation-job-states.mmd](diagrams/06-installation-job-states.mmd) | – |
| 7 | Invoice & payment states | [07-invoice-payment-states.mmd](diagrams/07-invoice-payment-states.mmd) | – |

The `.mmd` files are the source of truth. The diagrams below are copies that GitHub and VS Code render inline. Any Mermaid file can be opened as an editable Draw.io diagram via *Arrange → Insert → Advanced → Mermaid*.

---

## 1. System Overview

```mermaid
flowchart LR
    subgraph CLIENT["Browser – React SPA (Vite + TypeScript + Tailwind)"]
        direction TB
        CP["Customer Portal<br/>plans · addresses · pay · subscriptions"]
        OC["Office Console<br/>Super Admin · Branch Admin"]
        EA["Engineer App<br/>assigned jobs · status updates"]
        subgraph OFFLINE["Offline layer (engineer)"]
            direction TB
            SW["Service Worker<br/>caches app shell"]
            SE["Sync Engine<br/>replays outbox when online"]
            IDB[("IndexedDB<br/>job cache + update outbox")]
        end
        EA --> IDB
        SE --> IDB
    end

    subgraph API["Backend – Node.js + Express + TypeScript  (/api/v1)"]
        direction TB
        MW["Middleware chain<br/>helmet · CORS · request-id · pino logger<br/>JWT auth → RBAC + branch scope → Zod validation"]
        subgraph MODULES["Business modules  (routes → controller → service)"]
            direction TB
            AUTH["Auth and Users"]
            BR["Branches"]
            CUS["Customers and Addresses"]
            CAT["Services and Plans"]
            SUB["Subscriptions"]
            BILL["Invoices and Payments"]
            JOB["Installation Jobs"]
            SYNC["Offline Sync"]
            WH["Payment Webhooks<br/>raw body + HMAC verify"]
            ACT["Activation Service"]
            AUD["Audit Log"]
        end
        PPI["PaymentProvider interface"]
        ERR["Central error handler<br/>uniform error JSON"]
        PRISMA["Prisma ORM<br/>interactive transactions"]
        DOCS["Swagger UI  /api/docs"]
    end

    DB[("PostgreSQL<br/>FK · UNIQUE · CHECK constraints<br/>transactions · row locks")]
    PSP["Mock Payment Provider<br/>(swappable for Stripe / Razorpay)"]

    CP -- "HTTPS JSON + JWT" --> MW
    OC -- "HTTPS JSON + JWT" --> MW
    EA -- "HTTPS JSON + JWT" --> MW
    SE -- "POST /sync/installation-updates" --> MW
    MW --> MODULES
    MODULES -.-> ERR
    MODULES --> PRISMA
    PRISMA -- "SQL" --> DB
    BILL --> PPI
    PPI -- "createPayment()" --> PSP
    PSP -- "HMAC-signed webhook<br/>(retries, may duplicate or delay)" --> WH
    WH --> ACT
    SYNC --> ACT
    ACT --> AUD
```

### Component responsibilities

| Component | Responsible for | Not responsible for |
|-----------|-----------------|---------------------|
| **React SPA** | Rendering role-based screens, form validation for user experience, calling the API, holding the JWT in memory | Enforcing permissions or business rules. The server never trusts the client. |
| **Engineer offline layer** | Caching the app shell and assigned jobs, queueing updates in IndexedDB while offline, replaying them in order when the connection returns | Resolving conflicts. The server decides, and the app only displays the outcome. |
| **Middleware chain** | Security headers, CORS, request id, structured logging, JWT verification, role and branch checks, request validation | Business decisions |
| **Business modules** | Business rules, state transitions, transactions, audit writes | HTTP details. Services never touch `req` or `res`. |
| **Activation Service** | The *single* place that decides whether a subscription becomes active. Called by both the payment and installation flows. | – |
| **PaymentProvider interface** | Hiding the provider (`createPayment`, `verifyWebhookSignature`, `parseEvent`) behind one contract | Business logic. Swapping the mock for Stripe touches only this adapter. |
| **Central error handler** | Converting every error into one JSON shape with the right HTTP status, and hiding stack traces and internals in production | – |
| **PostgreSQL** | The final guardian of integrity: foreign keys, unique constraints (idempotency), check constraints, transactions, row locks | – |
| **Mock Payment Provider** | Simulating a real provider: creating payments and sending **HMAC-signed** webhooks over HTTP to our endpoint, including success, failure, duplicates and delays | – |

**Why the mock provider sends real HTTP webhooks:** if the mock called our service function directly, the signature check, raw-body parsing and retry behaviour would never be exercised. Sending real signed HTTP requests makes the demo test the same code path as production.

### Request lifecycle (example: office staff assigns an engineer)

```
PATCH /api/v1/installation-jobs/42/assign   Authorization: Bearer <jwt>
  1. helmet / CORS / request-id         → adds X-Request-Id, used in every log line
  2. authenticate                       → verify JWT signature and expiry → req.user = {id, role, branchId}
  3. authorize(['SUPER_ADMIN','BRANCH_ADMIN'])
  4. validate(body: {engineerId, expectedVersion})       → 400 on bad input
  5. controller → jobService.assign(user, jobId, input)
       ├─ load job; branch admin may only touch own-branch jobs   → 404 otherwise
       ├─ engineer must be active, role ENGINEER, same branch     → 422 otherwise
       ├─ UPDATE … WHERE id = 42 AND version = expectedVersion    → 409 if 0 rows
       └─ write audit_log (same transaction)
  6. 200 { data: job }        — or any thrown error → central handler → { error: {code, message, details} }
```

> A user who is not allowed to see another branch's job gets **404 rather than 403**, so they can't even find out that the job exists.

### API conventions (applied from Phase 4)

- Base path `/api/v1`. Webhooks are at `/api/v1/webhooks/payments`.
- Success: `{ "data": ..., "meta": { pagination } }`. Error: `{ "error": { "code": "CONFLICT", "message": "...", "details": [...] , "requestId": "..." } }`.
- Status codes: `400` validation · `401` not authenticated / bad signature · `403` wrong role · `404` not found or out of scope · `409` state or version conflict · `422` business-rule violation · `500` unexpected.

---

## 2. Payment Workflow

```mermaid
sequenceDiagram
    autonumber
    actor C as Customer
    participant FE as React SPA
    participant API as Express API
    participant DB as PostgreSQL
    participant PSP as Payment Provider (mock)

    C->>FE: Choose plan and address
    FE->>API: POST /subscriptions
    API->>DB: TX: subscription (pending + plan snapshot), invoice (open), installation job (pending), audit
    API-->>FE: 201 subscription + invoice

    C->>FE: Pay invoice
    FE->>API: POST /invoices/:id/payments (Idempotency-Key header)
    API->>DB: Invoice open? Payment already created for this key?
    alt Key already used
        API-->>FE: 200 existing payment (no second charge)
    else New checkout
        API->>PSP: createPayment(amount, currency, invoiceId)
        PSP-->>API: providerPaymentId
        API->>DB: INSERT payment (pending, provider_payment_id UNIQUE)
        API-->>FE: 201 payment pending
    end

    Note over PSP,API: Seconds to hours later. Provider retries on timeout or 5xx, re-sending the same event id.

    PSP->>API: POST /webhooks/payments (raw body + signature + timestamp headers)
    API->>API: Verify HMAC-SHA256 with timing-safe compare, check timestamp tolerance
    alt Signature invalid or timestamp too old
        API-->>PSP: 401 rejected, nothing processed, security warning logged
    else Signature valid
        API->>DB: BEGIN, INSERT payment_event (provider_event_id UNIQUE)
        alt Unique violation = event already processed
            API->>DB: ROLLBACK
            API-->>PSP: 200 duplicate, ignored
        else New event
            API->>DB: Lock subscription, invoice and payment rows (FOR UPDATE)
            alt Event = payment.failed
                API->>DB: payment = failed, invoice stays open (customer may retry)
            else Amount or currency differs from invoice
                API->>DB: payment = amount_mismatch, flagged for review, invoice unchanged
            else Success but invoice already paid, or subscription cancelled or expired
                API->>DB: payment = succeeded, refund_required = true, no activation
            else Success and everything matches
                API->>DB: payment = succeeded, invoice = paid
                API->>API: ActivationService.tryActivate(subscription)
            end
            API->>DB: INSERT audit_log, COMMIT
            API-->>PSP: 200 processed
        end
    end

    Note over API,DB: Any unexpected error rolls back the whole transaction and returns 500, so the provider retries safely.
```

### How each payment requirement is met

| Requirement | Mechanism |
|-------------|-----------|
| Verify webhook signature | `HMAC_SHA256(secret, timestamp + "." + rawBody)` compared with `crypto.timingSafeEqual`. The webhook route uses `express.raw()` because re-serialised JSON would not match the bytes the provider signed. |
| Replay protection | The signed timestamp must be within a tolerance window (e.g. 5 minutes). Providers re-sign each retry, so delayed *retries* still pass, but an old captured request cannot be replayed. |
| Duplicate callbacks | `payment_events.provider_event_id` is **UNIQUE**. The insert is the first statement in the transaction, so two simultaneous duplicates cannot both succeed: one gets a unique violation, and we answer `200` ("already processed"). |
| No duplicate payment records | `payments.provider_payment_id` is UNIQUE. The checkout endpoint takes an `Idempotency-Key`, so a double-click doesn't create two payments. |
| Amount/currency validation | The webhook amount and currency are compared with the **invoice in our DB**, never with values supplied by the client. |
| Delayed callback | Success after cancellation/expiry, or for an already-paid invoice, is still **recorded** (the money really moved) but flagged `refund_required`, and activation is not triggered. |
| Out-of-order events | The payment state machine makes `succeeded` terminal, so a late `payment.failed` cannot undo a success (see diagram 7). |
| Transactions | Event record, payment, invoice, activation check and audit are committed together, or nothing is. |
| Correct reply codes | `200` for processed *and* duplicate (stops retries), `401` for bad signature, `500` only for unexpected errors (provider retries, which is safe because of idempotency). |
| Audit trail | Every processed event writes an `audit_log` row. The raw event payload is kept in `payment_events` for investigation. |

---

## 3. Subscription Activation Workflow

```mermaid
flowchart TD
    T1(["Payment webhook:<br/>invoice becomes paid"]) --> TX
    T2(["Engineer sync / office update:<br/>installation job becomes completed"]) --> TX

    TX["BEGIN transaction<br/>lock subscription row FIRST (SELECT ... FOR UPDATE)<br/>consistent lock order prevents races and deadlocks"]
    TX --> OWN["Apply own change<br/>(invoice = paid  or  job = completed)"]
    OWN --> S{"Subscription<br/>status = pending?"}
    S -- "no (active / cancelled / expired)" --> NOOP["Do not activate<br/>(late payment → refund_required)"]
    S -- yes --> P{"Invoice paid?"}
    P -- no --> WAIT["Stay pending<br/>waiting for payment"]
    P -- yes --> I{"Latest installation<br/>job completed?"}
    I -- no --> WAIT2["Stay pending<br/>waiting for installation"]
    I -- yes --> ACT["status = active<br/>start_date = now<br/>end_date = now + snapshot duration<br/>activation_type = AUTOMATIC"]
    ACT --> AUD["INSERT audit_log"]
    NOOP --> AUD
    WAIT --> COMMIT
    WAIT2 --> COMMIT
    AUD --> COMMIT(["COMMIT"])

    subgraph OVR["Exceptional activation override"]
        direction TB
        R1(["Branch Admin requests override<br/>reason required"]) --> REQ[("override_request<br/>status = pending")]
        R0(["Super Admin"]) --> DEC
        REQ --> DEC{"Super Admin decision"}
        DEC -- reject --> RJ["request = rejected<br/>audit_log"]
        DEC -- approve --> CHK{"Server re-checks:<br/>role = SUPER_ADMIN?<br/>subscription still pending?<br/>reason present?"}
        CHK -- "no" --> DENY["403 Forbidden / 409 Conflict<br/>nothing changes"]
        CHK -- yes --> OA["status = active<br/>activation_type = OVERRIDE<br/>approved_by, reason, approved_at stored"]
        OA --> AUD
    end
```

### The race condition this design prevents

Payment and installation are completed by **two independent processes** that can finish at the same moment:

| Time | Webhook transaction (A) | Sync transaction (B) |
|------|-------------------------|----------------------|
| t1 | marks invoice paid | marks job completed |
| t2 | checks job: *not completed* (B not committed yet) | checks invoice: *not paid* (A not committed yet) |
| t3 | commits, stays pending | commits, stays pending |

Result without locking: **both conditions are true, but the subscription is stuck in `pending` forever.**

**Fix:** both flows lock the **subscription row first** (`SELECT … FOR UPDATE`) before changing anything. B must wait until A commits, so B's check then sees A's committed change and activates. Always locking in the same order (subscription → invoice/payment → job) also prevents deadlocks.

### Override rules

- **Only `SUPER_ADMIN` can approve.** This is checked in the service, not only by route middleware, so no future route can bypass it.
- The reason is mandatory. `approved_by`, `reason` and `approved_at` are stored on the subscription's override record, and an audit row is written.
- A Super Admin can raise and approve a request in one step. Branch Admins can only raise requests.
- An override only bypasses the *payment/installation* condition. It never revives a `cancelled` or `expired` subscription.

---

## 4. Installation Workflow with Offline Synchronisation

```mermaid
sequenceDiagram
    autonumber
    actor O as Office Staff
    participant API as Express API
    participant DB as PostgreSQL
    participant APP as Engineer App
    participant Q as IndexedDB outbox
    actor E as Engineer

    O->>API: PATCH /installation-jobs/:id/assign (engineerId, expected version 1)
    API->>DB: job pending → assigned, version 1 → 2, audit
    E->>APP: Open app while online
    APP->>API: GET /engineer/jobs
    API-->>APP: Assigned jobs (job version 2)
    APP->>Q: Cache jobs locally

    Note over APP: Connection lost
    E->>APP: Tap "Start work", later "Complete"
    APP->>Q: Enqueue U1 (key K1, baseVersion 2, to in_progress)
    APP->>Q: Enqueue U2 (key K2, baseVersion 3, to completed, dependsOn K1)
    Note over APP: UI shows 2 updates waiting to sync

    opt Office changes the job while the engineer is offline
        O->>API: Cancel or reschedule job
        API->>DB: status / schedule changed, version 2 → 3, audit
    end

    Note over APP: Connection restored (online event or retry timer)
    APP->>API: POST /sync/installation-updates [U1, U2] in creation order
    loop Each update, in its own transaction, job row locked
        API->>DB: Idempotency key already stored?
        alt Key already processed
            API-->>APP: duplicate (original result returned)
        else Job cancelled, OR baseVersion ≠ current version, OR dependsOn update not applied
            API->>DB: Store update as conflict, audit
            API-->>APP: conflict + current job from server
        else Engineer not assigned, OR transition not allowed
            API->>DB: Store update as rejected, audit
            API-->>APP: rejected + reason
        else Valid
            API->>DB: Apply status, version + 1, store update as applied, audit
            API->>API: If completed → ActivationService.tryActivate()
            API-->>APP: applied + new version
        end
    end

    APP->>Q: Remove applied and duplicate items, keep conflicts for review
    APP-->>E: Show conflicts and refreshed job (office change wins)
```

### Key ideas

**1. Optimistic concurrency with a version number.** Every change to a job (from the office or an engineer) increments `version`. An offline update says, in effect, *"I made this change while looking at version 2."* If the server is now at version 3, someone else changed the job in the meantime, so the update is **stale** and becomes a conflict instead of overwriting.

**2. Idempotency key per update.** The phone generates a UUID when the engineer taps a button. If the network drops *after* the server applied the update but *before* the phone received the response, the phone retries. The server finds the key and returns the original result instead of applying the update twice.

**3. `dependsOn` closes a subtle gap.** In the diagram, U1 conflicts (server is at version 3). U2 was created with `baseVersion 3`, the version the phone *expected* after U1, which by coincidence equals the server's version. Without `dependsOn`, U2 would be wrongly applied on top of the office's change. Because U2 depends on K1 and K1 was not applied, U2 also becomes a conflict.

**4. Office wins.** The engineer is shown the conflict and the refreshed job. Nothing is silently lost: every rejected update is stored with its outcome for audit.

**5. Each update is processed in its own transaction.** One bad update doesn't roll back the valid ones before it, and the response reports a result for each item.

**6. Implemented sync contract (Phase 5, module 10).** Each item result is one of the following:

- `APPLIED`, `CONFLICT` or `REJECTED`. These are final and stored. A retry with the same key returns the same answer.
- `DEFERRED`, with reason `DEPENDENCY_MISSING`. The update that this one depends on hasn't reached the server yet (for example, the outbox was sent out of order). Nothing is stored, and the item comes back with `retry: true`, so the device keeps it in the outbox and sends it again later.

The response also carries:

- `summary`: a count per outcome;
- `jobs`: every open job assigned to the engineer, plus any of their jobs the batch touched. A job missing from this list was cancelled or reassigned and can be dropped from the device.

Sending an empty batch is how the device simply refreshes. If processing crashes half-way (500), the device re-sends the whole batch. Items that were already processed replay their stored result, and the rest are processed normally.

---

## 5. State Machines

All status changes go through a central transition table in code. A check against the current status in the `UPDATE … WHERE status = …` clause makes the transition atomic.

**Subscription**

```mermaid
stateDiagram-v2
    [*] --> pending : customer purchases plan
    pending --> active : invoice paid AND installation completed
    pending --> active : Super Admin override (reason recorded)
    pending --> cancelled : customer / office cancels
    active --> cancelled : office cancels
    active --> expired : end_date passed
    cancelled --> [*]
    expired --> [*]
```

**Installation job** (every transition increments `version`)

```mermaid
stateDiagram-v2
    [*] --> pending : created with subscription
    pending --> assigned : office assigns engineer
    assigned --> assigned : office reassigns engineer
    assigned --> in_progress : engineer starts work
    assigned --> failed : engineer reports failure (e.g. customer absent)
    in_progress --> completed : engineer completes
    in_progress --> failed : engineer reports failure
    pending --> cancelled : office cancels
    assigned --> cancelled : office cancels
    in_progress --> cancelled : office cancels
    completed --> [*]
    failed --> [*] : office may create a new job attempt
    cancelled --> [*]
```

> The assignment lists `pending, assigned, in_progress, completed, failed`. **`cancelled` is added** because the assignment also requires handling office cancellation, and "failed" would wrongly blame the engineer.

**Invoice and payment**

```mermaid
stateDiagram-v2
    state Invoice {
        [*] --> open : created with subscription
        open --> paid : verified successful payment, amount and currency match
        open --> void : subscription cancelled before payment
        paid --> [*]
        void --> [*]
    }

    state Payment {
        [*] --> p_pending : checkout created
        p_pending --> succeeded : payment.succeeded webhook
        p_pending --> failed : payment.failed webhook
        p_pending --> amount_mismatch : amount or currency differs
        failed --> succeeded : provider reports later success (money moved)
        succeeded --> [*] : terminal, later failure events ignored
        amount_mismatch --> [*] : manual review
        p_pending : pending
    }
```

---

## 6. Cross-cutting Concerns

| Concern | Approach |
|---------|----------|
| **Authentication** | Short-lived JWT access token (e.g. 15 min) signed with a secret from the environment. Passwords hashed with bcrypt. Login responses never reveal whether the email or the password was wrong. |
| **Authorization** | Two layers: (1) a route-level role check, (2) service-level **scope** checks (branch, own customer record, own assigned jobs). Out-of-scope resources return 404. |
| **Validation** | A Zod schema on every body, query and params. Unknown fields are stripped. |
| **Errors** | Typed `AppError` subclasses map to HTTP codes in one handler. Unexpected errors return a generic 500 plus a `requestId` for log lookup. |
| **Logging** | Pino JSON logs with request id. `authorization`, `password`, `token`, and webhook secrets/signatures are redacted. |
| **Audit** | `audit_logs` (actor, action, entity, entity id, before/after summary, timestamp) are written **inside the same transaction** as the change, so an audit entry exists if and only if the change happened. |
| **Scalability** | The API is stateless (JWT, no server sessions), so multiple instances can run behind a load balancer. Correctness relies on DB constraints and locks, which work across instances, unlike in-memory locks. List endpoints are paginated, and foreign keys and status columns are indexed (Phase 3). |
| **Configuration** | All secrets and URLs come from environment variables, validated at startup. The app refuses to start if any are missing. |

## 7. Key Decisions and Trade-offs

| Decision | Alternative considered | Why this choice |
|----------|------------------------|-----------------|
| Modular monolith | Microservices | One team, one deployable, and shared transactions across payment and activation. Modules have clear boundaries and could be split later. |
| DB unique constraints for idempotency | Redis / in-memory dedupe cache | Survives restarts, works across instances, and sits atomically inside the same transaction. |
| Row locks (pessimistic) for activation | Retry loops, or SERIALIZABLE isolation everywhere | A short, targeted lock on one row is simple to reason about and test. |
| Version numbers (optimistic) for offline sync | Last-write-wins by timestamp | Phone clocks are unreliable, and last-write-wins silently loses office changes. |
| Strict conflict policy (any office change → conflict) | Field-level merge | Simple and safe. Field-level merge is listed as a future improvement. |
| Synchronous webhook processing | Queue (e.g. BullMQ) + worker | Lower complexity for this scope, and idempotency makes it safe. A queue is a future improvement for high volume. |
| Web app with offline queue | Native mobile app | Fits the required React stack and works on any device. |

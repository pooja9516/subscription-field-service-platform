# Roles and Permissions (RBAC)

## Roles

Roles are a fixed PostgreSQL enum (`Role`), not editable data. The assignment defines exactly four roles. A fixed set keeps every permission check in reviewed, tested code instead of in configuration that could be changed at runtime.

| Role | Branch | Description |
|------|--------|-------------|
| `SUPER_ADMIN` | none (all branches) | Platform owner: branches, staff, catalogue. **Only role that can approve activation overrides.** |
| `BRANCH_ADMIN` | exactly one (required) | Office staff of a branch: customers, subscriptions, invoices, installation jobs, engineers of their branch |
| `FIELD_ENGINEER` | exactly one (required) | Sees and updates only installation jobs assigned to them |
| `CUSTOMER` | via their customer record | Own profile, addresses, subscriptions, invoices and payments |

The branch rules are enforced by the database (`users_branch_by_role_chk`). A role is set when the user is created and cannot be changed afterwards. To change someone's role, deactivate the account and create a new one. This avoids edge cases such as a field engineer with open jobs becoming a Branch Admin.

## How permissions are enforced

Every check runs on the **backend**. The frontend only hides what a user cannot use.

| Layer | Where | Question it answers | Failure |
|-------|-------|---------------------|---------|
| 1. Authentication | `authenticate` middleware | Who are you? The token is verified, then the user is loaded fresh from the DB and must be active. | 401 |
| 2. Role check | `requireRole(...)` on each route | Can your role use this endpoint at all? | 403 |
| 3. Scope check | Inside each service | Can you touch **this** record (own branch, own customer data, own assigned job)? | 404 (existence is not revealed) |
| 4. Business rules | Inside each service | Is this action allowed in the record's current state? | 409 / 422 |

**Filters never widen scope.** On every list endpoint the scope rule is combined with the caller's query filters using `AND`. A Branch Admin who asks for `?branchId=<another branch>`, or a customer who asks for `?isActive=false` plans, gets an empty result, never someone else's data.

## Permission matrix

**Yes** = allowed · **Branch** = own branch only · **Own** = own records only · **Assigned** = jobs assigned to the engineer only · **No** = forbidden

### Implemented

| Endpoint | Public | Super Admin | Branch Admin | Engineer | Customer |
|----------|:-----:|:-----------:|:------------:|:--------:|:--------:|
| `POST /auth/register` | Yes (creates a customer) | – | – | – | – |
| `POST /auth/login` | Yes (rate-limited) | – | – | – | – |
| `GET /auth/me`, `POST /auth/change-password` | No | Own | Own | Own | Own |
| `POST /users` | No | Yes (any staff role) | Branch (engineers only) | No | No |
| `GET /users`, `GET /users/:id` | No | Yes | Branch | No | No |
| `PATCH /users/:id` | No | Yes (incl. branch move) | Branch (engineers only, no branch move) | No | No |
| `GET /branches/public` | Yes (active branches, minimal fields) | Yes | Yes | Yes | Yes |
| `GET /branches`, `GET /branches/:id` | No | Yes | Branch | No | No |
| `POST /branches`, `PATCH /branches/:id` | No | Yes | No | No | No |
| `POST /customers`, `GET /customers` | No | Yes | Branch | No | No |
| `GET /customers/:id`, `PATCH /customers/:id` | No | Yes | Branch | No | Own (no branch change) |
| `GET/POST /customers/:id/addresses` | No | Yes | Branch | No | Own |
| `GET/PATCH/DELETE /customers/:id/addresses/:addressId` | No | Yes | Branch | No | Own |
| `GET /services`, `/services/:id`, `/plans`, `/plans/:id` | No | Yes (full catalogue) | active only | active only | active only |
| `POST/PATCH /services`, `POST/PATCH /plans` | No | Yes | No | No | No |
| `POST /subscriptions` (purchase) | No | Yes | Branch | No | Own (own addresses) |
| `GET /subscriptions`, `GET /subscriptions/:id` | No | Yes | Branch | No | Own |
| `POST /subscriptions/:id/cancel` | No | Yes | Branch | No | Own (pending only) |
| `POST /subscriptions/expire-due` (maintenance) | No | Yes | No | No | No |
| `GET /invoices`, `GET /invoices/:id` | No | Yes | Branch | No | Own |
| `POST /invoices/:id/payments` (checkout, `Idempotency-Key` required) | No | Yes | Branch | No | Own |
| `GET /payments` (incl. refund review queue) | No | Yes | Branch | No | No |
| `GET /payments/:id` | No | Yes | Branch | No | Own |
| `GET /installation-jobs`, `GET /installation-jobs/:id` | No | Yes | Branch | Assigned (incl. later cancelled) | Own (reduced view: no notes, version or contact data) |
| `POST /installation-jobs` (new attempt after failed/cancelled) | No | Yes | Branch | No | No |
| `POST /installation-jobs/:id/cancel` (`version` required) | No | Yes | Branch | No | No |
| `POST /installation-jobs/:id/assign` (assign / reassign / reschedule, `version` required) | No | Yes | Branch (active engineers of the branch) | No | No |
| `POST /installation-jobs/:id/updates` (status update, `idempotencyKey` + `baseVersion`) | No | No | No | Assigned | No |
| `POST /sync/installation-updates` (offline outbox replay, 0–50 updates; empty = refresh) | No | No | No | Assigned | No |
| `POST /activation-overrides` (request, reason ≥ 10 chars) | No | Yes | Branch | No | No |
| `GET /activation-overrides`, `GET /activation-overrides/:id` | No | Yes | Branch | No | No |
| `POST /activation-overrides/:id/approve`, `/reject` (note required to reject) | No | Yes (not their own request) | No | No | No |
| `GET /audit-logs` (filters: entity, action or `prefix.`, actor, system-only, request id, time range) | No | Yes (all, incl. platform-wide) | Branch (entries of their branch) | No | No |
| `POST /webhooks/payments` | Provider only: no JWT, HMAC signature required | – | – | – | – |
| `POST /dev/mock-payments/:id/simulate` (demo, only if `ENABLE_PAYMENT_SIMULATOR=true`) | No | Yes | Branch | No | Own |

Additional rules:
- Nobody can deactivate their own account.
- An engineer with open jobs cannot be deactivated or moved to another branch.
- A branch with open installation jobs cannot be deactivated.
- Engineer updates are checked in this order, under the subscription + job row locks: assigned to this engineer (else `403 NOT_ASSIGNED`), job not cancelled (else `409 JOB_CANCELLED`, office wins), `baseVersion` current (else `409 STALE_VERSION`), transition allowed (else `422 INVALID_TRANSITION`). Every outcome is stored, so retrying the same `idempotencyKey` returns the same answer.
- Activation overrides follow the **four-eyes principle**. Only a Super Admin decides (assumption A3), and never on a request they raised themselves (`403`). Approval records the approver, time, note and the conditions still missing (payment and/or installation), and activates with `activationType = OVERRIDE` linked to the request. A payment that arrives after an override settles the open invoice normally.
- The payment webhook is the only unauthenticated write endpoint. Its "authentication" is the HMAC-SHA256 signature over `timestamp.rawBody` with a shared secret, plus a ±`PAYMENT_WEBHOOK_TOLERANCE_SECONDS` freshness window. Unsigned, tampered or stale requests get `401` and are not stored. Webhook-driven changes are audited with `actor = null` (system).
- The payment simulator is a demo tool, disabled by default. It reuses the payment scope check (`404` for someone else's payment) and sends webhooks only to a configured or loopback URL, never one derived from request headers.
- An address used by any subscription keeps its location (only the label can change). Deleting it archives it if it has only ended subscriptions, and is refused while it has a pending or active one.
- The audit log is read-only through the API (there is no write, edit or delete endpoint), and append-only in the database (a trigger rejects `UPDATE` and `DELETE`).

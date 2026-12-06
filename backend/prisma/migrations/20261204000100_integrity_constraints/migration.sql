-- =============================================================================
-- Integrity rules that Prisma's schema language cannot express.
-- Documented in docs/database.md. When generating future migrations, review the
-- SQL and never let a generated migration drop these objects.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- users / customers
-- -----------------------------------------------------------------------------
ALTER TABLE "users"
  ADD CONSTRAINT "users_email_lowercase_chk" CHECK ("email" = lower("email")),
  -- Staff and engineers must belong to a branch; super admins and customer
  -- logins must not (a customer's branch comes from the customers table).
  ADD CONSTRAINT "users_branch_by_role_chk" CHECK (
    ("role" IN ('BRANCH_ADMIN', 'FIELD_ENGINEER') AND "branch_id" IS NOT NULL)
    OR ("role" IN ('SUPER_ADMIN', 'CUSTOMER') AND "branch_id" IS NULL)
  );

ALTER TABLE "customers"
  ADD CONSTRAINT "customers_email_lowercase_chk" CHECK ("email" IS NULL OR "email" = lower("email"));

ALTER TABLE "addresses"
  ADD CONSTRAINT "addresses_country_format_chk" CHECK ("country" ~ '^[A-Z]{2}$');

-- -----------------------------------------------------------------------------
-- plans
-- -----------------------------------------------------------------------------
ALTER TABLE "plans"
  ADD CONSTRAINT "plans_price_non_negative_chk" CHECK ("price_minor" >= 0),
  ADD CONSTRAINT "plans_duration_positive_chk" CHECK ("duration_months" > 0),
  ADD CONSTRAINT "plans_currency_format_chk" CHECK ("currency" ~ '^[A-Z]{3}$');

-- -----------------------------------------------------------------------------
-- subscriptions
-- -----------------------------------------------------------------------------
ALTER TABLE "subscriptions"
  ADD CONSTRAINT "subscriptions_snapshot_price_chk" CHECK ("price_minor_snapshot" >= 0),
  ADD CONSTRAINT "subscriptions_snapshot_duration_chk" CHECK ("duration_months_snapshot" > 0),
  ADD CONSTRAINT "subscriptions_snapshot_currency_chk" CHECK ("currency_snapshot" ~ '^[A-Z]{3}$'),
  -- A subscription that is (or was) active must record how and when.
  ADD CONSTRAINT "subscriptions_activation_fields_chk" CHECK (
    "status" NOT IN ('ACTIVE', 'EXPIRED')
    OR ("activation_type" IS NOT NULL AND "activated_at" IS NOT NULL
        AND "start_date" IS NOT NULL AND "end_date" IS NOT NULL)
  ),
  ADD CONSTRAINT "subscriptions_date_order_chk" CHECK (
    "start_date" IS NULL OR "end_date" IS NULL OR "end_date" > "start_date"
  ),
  -- OVERRIDE activation <=> an approving override request is linked.
  ADD CONSTRAINT "subscriptions_override_link_chk" CHECK (
    ("activation_type" IS DISTINCT FROM 'OVERRIDE') = ("override_request_id" IS NULL)
  ),
  ADD CONSTRAINT "subscriptions_cancelled_fields_chk" CHECK (
    "status" <> 'CANCELLED' OR "cancelled_at" IS NOT NULL
  );

-- Business rule: at most one live (pending/active) subscription per address per service.
CREATE UNIQUE INDEX "subscriptions_one_live_per_address_service_uq"
  ON "subscriptions" ("address_id", "service_id")
  WHERE "status" IN ('PENDING', 'ACTIVE');

-- -----------------------------------------------------------------------------
-- activation_override_requests
-- -----------------------------------------------------------------------------
ALTER TABLE "activation_override_requests"
  ADD CONSTRAINT "override_reason_not_blank_chk" CHECK (length(btrim("reason")) > 0),
  -- Decided <=> approver and time recorded.
  ADD CONSTRAINT "override_decision_fields_chk" CHECK (
    ("status" = 'PENDING') = ("decided_by_id" IS NULL AND "decided_at" IS NULL)
  );

-- At most one open override request per subscription.
CREATE UNIQUE INDEX "override_one_pending_per_subscription_uq"
  ON "activation_override_requests" ("subscription_id")
  WHERE "status" = 'PENDING';

-- -----------------------------------------------------------------------------
-- invoices / payments
-- -----------------------------------------------------------------------------
ALTER TABLE "invoices"
  ADD CONSTRAINT "invoices_amount_non_negative_chk" CHECK ("amount_minor" >= 0),
  ADD CONSTRAINT "invoices_currency_format_chk" CHECK ("currency" ~ '^[A-Z]{3}$'),
  -- PAID <=> settlement time and settling payment recorded.
  ADD CONSTRAINT "invoices_paid_fields_chk" CHECK (
    ("status" = 'PAID') = ("paid_at" IS NOT NULL AND "paid_by_payment_id" IS NOT NULL)
  );

ALTER TABLE "payments"
  ADD CONSTRAINT "payments_amount_non_negative_chk" CHECK ("amount_minor" >= 0),
  ADD CONSTRAINT "payments_currency_format_chk" CHECK ("currency" ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT "payments_reported_currency_format_chk" CHECK (
    "reported_currency" IS NULL OR "reported_currency" ~ '^[A-Z]{3}$'
  ),
  ADD CONSTRAINT "payments_idempotency_key_not_blank_chk" CHECK (length(btrim("idempotency_key")) > 0),
  ADD CONSTRAINT "payments_succeeded_fields_chk" CHECK (
    "status" <> 'SUCCEEDED' OR "succeeded_at" IS NOT NULL
  ),
  ADD CONSTRAINT "payments_refund_reason_chk" CHECK (
    NOT "refund_required" OR "refund_reason" IS NOT NULL
  );

-- -----------------------------------------------------------------------------
-- installation_jobs / installation_updates
-- -----------------------------------------------------------------------------
ALTER TABLE "installation_jobs"
  ADD CONSTRAINT "jobs_version_positive_chk" CHECK ("version" >= 1),
  ADD CONSTRAINT "jobs_attempt_positive_chk" CHECK ("attempt_number" >= 1),
  ADD CONSTRAINT "jobs_engineer_required_chk" CHECK (
    "status" NOT IN ('ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'FAILED')
    OR "assigned_engineer_id" IS NOT NULL
  ),
  ADD CONSTRAINT "jobs_completed_fields_chk" CHECK ("status" <> 'COMPLETED' OR "completed_at" IS NOT NULL),
  ADD CONSTRAINT "jobs_failed_fields_chk" CHECK ("status" <> 'FAILED' OR "failure_reason" IS NOT NULL),
  ADD CONSTRAINT "jobs_cancelled_fields_chk" CHECK ("status" <> 'CANCELLED' OR "cancelled_at" IS NOT NULL);

-- At most one open installation job per subscription (assumption A8).
CREATE UNIQUE INDEX "jobs_one_open_per_subscription_uq"
  ON "installation_jobs" ("subscription_id")
  WHERE "status" IN ('PENDING', 'ASSIGNED', 'IN_PROGRESS');

ALTER TABLE "installation_updates"
  ADD CONSTRAINT "updates_base_version_positive_chk" CHECK ("base_version" >= 1),
  -- Engineers can only move a job to these statuses.
  ADD CONSTRAINT "updates_engineer_status_chk" CHECK ("to_status" IN ('IN_PROGRESS', 'COMPLETED', 'FAILED')),
  ADD CONSTRAINT "updates_key_not_blank_chk" CHECK (length(btrim("idempotency_key")) > 0),
  ADD CONSTRAINT "updates_no_self_dependency_chk" CHECK (
    "depends_on_key" IS NULL OR "depends_on_key" <> "idempotency_key"
  ),
  ADD CONSTRAINT "updates_applied_version_chk" CHECK (
    ("outcome" = 'APPLIED') = ("resulting_version" IS NOT NULL)
  );

-- -----------------------------------------------------------------------------
-- audit_logs: append-only
-- Row-level UPDATE/DELETE is rejected. (TRUNCATE is not row-level; test suites
-- use it to reset the test database. Production DB roles should not have it.)
-- -----------------------------------------------------------------------------
CREATE FUNCTION "audit_logs_reject_modification"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "audit_logs_append_only"
  BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION "audit_logs_reject_modification"();

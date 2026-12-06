import {
  InstallationJobStatus,
  InvoiceStatus,
  OverrideRequestStatus,
  Prisma,
  Role,
  SubscriptionStatus,
} from '@prisma/client';
import { prisma } from '../../lib/prisma';
import type { RequestContext } from '../../lib/context';
import { toSkipTake } from '../../lib/pagination';
import { isUniqueViolation } from '../../lib/prisma-errors';
import { BusinessRuleError, ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../lib/errors';
import { recordAudit } from '../audit/audit.service';
import { customerScopeFilter, loadCustomerInScope } from '../customers/customers.service';
import { OPEN_JOB_STATUSES } from '../installations/installations.schemas';
import {
  subscriptionDetailSelect,
  subscriptionSummarySelect,
  type CancelSubscriptionInput,
  type CreateSubscriptionInput,
  type ListSubscriptionsQuery,
} from './subscriptions.schemas';

const CANCELLABLE: SubscriptionStatus[] = [SubscriptionStatus.PENDING, SubscriptionStatus.ACTIVE];

/** Role scope for subscriptions, as a Prisma filter (AND-ed with any caller filters). */
function scopeFilter(ctx: RequestContext): Prisma.SubscriptionWhereInput {
  return { customer: customerScopeFilter(ctx) };
}

async function findInScope(ctx: RequestContext, id: string, db: Prisma.TransactionClient = prisma) {
  const subscription = await db.subscription.findFirst({
    where: { AND: [{ id }, scopeFilter(ctx)] },
    select: subscriptionDetailSelect,
  });
  if (!subscription) throw new NotFoundError('Subscription');
  return subscription;
}

/** Resolves which customer the purchase is for, enforcing role scope. */
async function resolveCustomer(ctx: RequestContext, customerId: string | undefined) {
  if (ctx.actor.role === Role.CUSTOMER && !customerId) {
    const own = await prisma.customer.findUnique({ where: { userId: ctx.actor.id }, select: { id: true } });
    if (!own) throw new BusinessRuleError('Your account has no customer profile');
    customerId = own.id;
  }
  if (!customerId) throw new ValidationError([{ location: 'body', path: 'customerId', message: 'is required' }]);
  return loadCustomerInScope(ctx, customerId);
}

/**
 * Purchase: subscription (with plan snapshot) + invoice + first installation job,
 * all in ONE transaction. Either everything exists afterwards, or nothing does.
 */
export async function purchaseSubscription(ctx: RequestContext, input: CreateSubscriptionInput) {
  const customer = await resolveCustomer(ctx, input.customerId);

  try {
    const id = await prisma.$transaction(async (tx) => {
      // 1. Branch must be active. FOR SHARE: blocks a concurrent branch
      //    deactivation (FOR UPDATE) until we commit, but not other purchases.
      const branch = await tx.$queryRaw<{ is_active: boolean }[]>`
        SELECT is_active FROM branches WHERE id = ${customer.branchId}::uuid FOR SHARE`;
      if (!branch[0]?.is_active) throw new BusinessRuleError('The customer\'s branch is inactive');

      // 2. Address must belong to this customer and not be archived. Row lock
      //    prevents it being archived/edited while we create the subscription.
      const address = await tx.$queryRaw<{ archived_at: Date | null }[]>`
        SELECT archived_at FROM addresses
        WHERE id = ${input.addressId}::uuid AND customer_id = ${customer.id}::uuid FOR UPDATE`;
      if (address.length === 0) throw new NotFoundError('Address');
      if (address[0]!.archived_at) throw new BusinessRuleError('This address is archived');

      // 3. Plan and its service must currently be on sale.
      const plan = await tx.plan.findUnique({
        where: { id: input.planId },
        include: { service: { select: { name: true, isActive: true } } },
      });
      if (!plan || !plan.isActive || !plan.service.isActive) throw new BusinessRuleError('This plan is not available');
      if (plan.priceMinor <= 0) throw new BusinessRuleError('Free plans cannot be purchased online');

      // 4. Subscription with an immutable snapshot of the plan. The partial unique
      //    index rejects a second live subscription for the same address + service.
      const subscription = await tx.subscription.create({
        data: {
          customerId: customer.id,
          addressId: input.addressId,
          planId: plan.id,
          serviceId: plan.serviceId,
          status: SubscriptionStatus.PENDING,
          planNameSnapshot: plan.name,
          serviceNameSnapshot: plan.service.name,
          priceMinorSnapshot: plan.priceMinor,
          currencySnapshot: plan.currency,
          durationMonthsSnapshot: plan.durationMonths,
          termsSnapshot: plan.terms,
          createdById: ctx.actor.id,
        },
        select: { id: true },
      });

      // 5. Invoice amount comes from the snapshot, never from the client.
      const invoice = await tx.invoice.create({
        data: { subscriptionId: subscription.id, amountMinor: plan.priceMinor, currency: plan.currency },
        select: { id: true, number: true },
      });

      // 6. First installation attempt.
      const job = await tx.installationJob.create({
        data: {
          subscriptionId: subscription.id,
          attemptNumber: 1,
          preferredDate: input.preferredInstallDate ? new Date(`${input.preferredInstallDate}T00:00:00Z`) : null,
        },
        select: { id: true },
      });

      await recordAudit(tx, {
        actor: ctx.actor,
        action: 'subscription.purchased',
        entityType: 'subscription',
        entityId: subscription.id,
        branchId: customer.branchId,
        metadata: {
          customerId: customer.id,
          addressId: input.addressId,
          planId: plan.id,
          priceMinor: plan.priceMinor,
          currency: plan.currency,
          invoiceId: invoice.id,
          installationJobId: job.id,
        },
        requestId: ctx.requestId,
      });
      return subscription.id;
    });
    return findInScope(ctx, id);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new ConflictError('This address already has a pending or active subscription for this service');
    }
    throw err;
  }
}

export async function listSubscriptions(ctx: RequestContext, query: ListSubscriptionsQuery) {
  const filters: Prisma.SubscriptionWhereInput = {
    ...(query.status ? { status: query.status } : {}),
    ...(query.customerId ? { customerId: query.customerId } : {}),
    ...(query.addressId ? { addressId: query.addressId } : {}),
    ...(query.serviceId ? { serviceId: query.serviceId } : {}),
  };
  const where: Prisma.SubscriptionWhereInput = { AND: [filters, scopeFilter(ctx)] };

  const [items, total] = await prisma.$transaction([
    prisma.subscription.findMany({
      where,
      select: subscriptionSummarySelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      ...toSkipTake(query),
    }),
    prisma.subscription.count({ where }),
  ]);
  return { items, total };
}

export function getSubscription(ctx: RequestContext, id: string) {
  return findInScope(ctx, id);
}

/**
 * Cancels a pending or active subscription and settles everything attached to it
 * in the same transaction. The subscription row is locked FIRST, the same lock
 * order used by payment webhooks and installation sync, so these flows serialise.
 */
export async function cancelSubscription(ctx: RequestContext, id: string, input: CancelSubscriptionInput) {
  await prisma.$transaction(async (tx) => {
    await findInScope(ctx, id, tx); // scope check (404 if not visible)
    const [locked] = await tx.$queryRaw<{ status: SubscriptionStatus; branch_id: string }[]>`
      SELECT s.status, c.branch_id FROM subscriptions s JOIN customers c ON c.id = s.customer_id
      WHERE s.id = ${id}::uuid FOR UPDATE OF s`;
    const status = locked!.status; // re-read under the lock: may have changed since the scope check

    if (!CANCELLABLE.includes(status)) throw new ConflictError(`A ${status.toLowerCase()} subscription cannot be cancelled`);
    if (ctx.actor.role === Role.CUSTOMER && status !== SubscriptionStatus.PENDING) {
      throw new ForbiddenError('Active subscriptions can only be cancelled by the office');
    }

    const now = new Date();
    await tx.subscription.update({
      where: { id },
      data: { status: SubscriptionStatus.CANCELLED, cancelledAt: now, cancelledById: ctx.actor.id, cancellationReason: input.reason },
    });

    // Invoice: unpaid -> void; paid -> flag the settling payment for refund review.
    let invoiceOutcome: 'voided' | 'refund_flagged' | null = null;
    const invoice = await tx.invoice.findUnique({ where: { subscriptionId: id }, select: { id: true, status: true, paidByPaymentId: true } });
    if (invoice?.status === InvoiceStatus.OPEN) {
      await tx.invoice.update({ where: { id: invoice.id }, data: { status: InvoiceStatus.VOID } });
      invoiceOutcome = 'voided';
    } else if (invoice?.status === InvoiceStatus.PAID && invoice.paidByPaymentId) {
      await tx.payment.update({
        where: { id: invoice.paidByPaymentId },
        data: { refundRequired: true, refundReason: 'Subscription cancelled after payment' },
      });
      invoiceOutcome = 'refund_flagged';
    }

    // Open installation job -> cancelled. Bumping the version makes any update an
    // engineer prepared offline against the old version a conflict on sync.
    const jobs = await tx.installationJob.updateMany({
      where: { subscriptionId: id, status: { in: OPEN_JOB_STATUSES } },
      data: {
        status: InstallationJobStatus.CANCELLED,
        cancelledAt: now,
        cancellationReason: `Subscription cancelled: ${input.reason}`,
        version: { increment: 1 },
      },
    });

    const overrides = await tx.activationOverrideRequest.updateMany({
      where: { subscriptionId: id, status: OverrideRequestStatus.PENDING },
      data: { status: OverrideRequestStatus.REJECTED, decidedById: ctx.actor.id, decidedAt: now, decisionNote: 'Subscription cancelled' },
    });

    await recordAudit(tx, {
      actor: ctx.actor,
      action: 'subscription.cancelled',
      entityType: 'subscription',
      entityId: id,
      branchId: locked!.branch_id,
      metadata: {
        reason: input.reason,
        previousStatus: status,
        invoice: invoiceOutcome,
        installationJobsCancelled: jobs.count,
        overrideRequestsClosed: overrides.count,
      },
      requestId: ctx.requestId,
    });
  });
  return findInScope(ctx, id);
}

/**
 * Maintenance: marks active subscriptions whose end date has passed as EXPIRED.
 * Meant to be called by a scheduler (e.g. a daily cron hitting this endpoint).
 * SKIP LOCKED lets it run safely alongside other work, and the batch limit keeps
 * each transaction short; call again while `expired` equals the batch size.
 */
export async function expireDueSubscriptions(ctx: RequestContext, batchSize = 500): Promise<{ expired: number }> {
  return prisma.$transaction(async (tx) => {
    const due = await tx.$queryRaw<{ id: string; branch_id: string }[]>`
      SELECT s.id, c.branch_id FROM subscriptions s JOIN customers c ON c.id = s.customer_id
      WHERE s.status = 'ACTIVE' AND s.end_date <= now()
      ORDER BY s.end_date
      LIMIT ${batchSize}
      FOR UPDATE OF s SKIP LOCKED`;
    if (due.length === 0) return { expired: 0 };

    await tx.subscription.updateMany({
      where: { id: { in: due.map((d) => d.id) } },
      data: { status: SubscriptionStatus.EXPIRED },
    });
    await tx.auditLog.createMany({
      data: due.map((d) => ({
        actorId: ctx.actor.id,
        actorRole: ctx.actor.role,
        action: 'subscription.expired',
        entityType: 'subscription',
        entityId: d.id,
        branchId: d.branch_id,
        requestId: ctx.requestId,
      })),
    });
    return { expired: due.length };
  });
}

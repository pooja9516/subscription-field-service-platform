import { ActivationType, InstallationJobStatus, InvoiceStatus, Prisma, SubscriptionStatus, type Role } from '@prisma/client';
import { addMonthsUtc } from '../../lib/dates';
import { recordAudit } from '../audit/audit.service';

export interface ActivationContext {
  actor: { id: string; role: Role } | null; // null = system (e.g. payment webhook)
  requestId?: string;
}

/**
 * THE single place that decides automatic activation:
 *   PENDING  AND  invoice PAID  AND  an installation job COMPLETED  ->  ACTIVE
 *
 * Called by every flow that can satisfy the last missing condition (payment
 * webhook, installation completion). PRECONDITION: the caller's transaction
 * already holds the subscription row lock (SELECT ... FOR UPDATE). Because all
 * those flows lock the subscription first, they run one after another, and
 * whichever finishes last sees both conditions true and activates.
 * Returns true if this call activated the subscription.
 */
export async function tryActivate(
  tx: Prisma.TransactionClient,
  subscriptionId: string,
  ctx: ActivationContext,
): Promise<boolean> {
  const subscription = await tx.subscription.findUniqueOrThrow({
    where: { id: subscriptionId },
    select: { status: true, invoice: { select: { status: true } } },
  });
  if (subscription.status !== SubscriptionStatus.PENDING) return false;
  if (subscription.invoice?.status !== InvoiceStatus.PAID) return false;

  const completedJob = await tx.installationJob.findFirst({
    where: { subscriptionId, status: InstallationJobStatus.COMPLETED },
    select: { id: true },
  });
  if (!completedJob) return false;

  return activate(tx, subscriptionId, ctx, { type: ActivationType.AUTOMATIC, auditMetadata: { installationJobId: completedJob.id } });
}

/**
 * Sets a PENDING subscription ACTIVE with its term dates and writes the
 * `subscription.activated` audit entry. Used by automatic activation (above)
 * and by an approved override. Same precondition: subscription row is locked.
 *
 * The term starts at activation (assumption A9), not at purchase, so the
 * customer never loses paid months while waiting for installation.
 */
export async function activate(
  tx: Prisma.TransactionClient,
  subscriptionId: string,
  ctx: ActivationContext,
  how: { type: ActivationType; overrideRequestId?: string; auditMetadata?: Prisma.InputJsonObject },
): Promise<boolean> {
  const subscription = await tx.subscription.findUniqueOrThrow({
    where: { id: subscriptionId },
    select: { durationMonthsSnapshot: true, customer: { select: { branchId: true } } },
  });
  const now = new Date();
  const endDate = addMonthsUtc(now, subscription.durationMonthsSnapshot);

  // Conditional update: a second, racing activation (should the lock contract
  // ever be broken) would update 0 rows instead of activating twice.
  const updated = await tx.subscription.updateMany({
    where: { id: subscriptionId, status: SubscriptionStatus.PENDING },
    data: {
      status: SubscriptionStatus.ACTIVE,
      activationType: how.type,
      overrideRequestId: how.overrideRequestId ?? null,
      activatedAt: now,
      startDate: now,
      endDate,
    },
  });
  if (updated.count === 0) return false;

  await recordAudit(tx, {
    actor: ctx.actor,
    action: 'subscription.activated',
    entityType: 'subscription',
    entityId: subscriptionId,
    branchId: subscription.customer.branchId,
    metadata: {
      activationType: how.type,
      startDate: now.toISOString(),
      endDate: endDate.toISOString(),
      ...(how.overrideRequestId ? { overrideRequestId: how.overrideRequestId } : {}),
      ...how.auditMetadata,
    },
    ...(ctx.requestId ? { requestId: ctx.requestId } : {}),
  });
  return true;
}

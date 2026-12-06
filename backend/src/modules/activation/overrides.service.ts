import { ActivationType, InstallationJobStatus, InvoiceStatus, OverrideRequestStatus, Prisma, Role, SubscriptionStatus } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import type { RequestContext } from '../../lib/context';
import { toSkipTake } from '../../lib/pagination';
import { isUniqueViolation } from '../../lib/prisma-errors';
import { ConflictError, ForbiddenError, NotFoundError } from '../../lib/errors';
import { recordAudit } from '../audit/audit.service';
import { customerScopeFilter } from '../customers/customers.service';
import { activate } from './activation.service';
import {
  overrideSelect,
  toOverrideDto,
  type ApproveOverrideInput,
  type CreateOverrideInput,
  type ListOverridesQuery,
  type RejectOverrideInput,
} from './overrides.schemas';

/** Office scope: Super Admin all, Branch Admin their branch (other roles never reach here). */
function overrideScope(ctx: RequestContext): Prisma.ActivationOverrideRequestWhereInput {
  return { subscription: { customer: customerScopeFilter(ctx) } };
}

async function findInScope(ctx: RequestContext, id: string) {
  const row = await prisma.activationOverrideRequest.findFirst({ where: { AND: [{ id }, overrideScope(ctx)] }, select: overrideSelect });
  if (!row) throw new NotFoundError('Activation override request');
  return toOverrideDto(row);
}

/** Locks the subscription (first, as everywhere) and returns its state for the checks. */
async function lockSubscription(tx: Prisma.TransactionClient, subscriptionId: string) {
  const [row] = await tx.$queryRaw<{ status: SubscriptionStatus; branch_id: string }[]>`
    SELECT s.status, c.branch_id FROM subscriptions s JOIN customers c ON c.id = s.customer_id
    WHERE s.id = ${subscriptionId}::uuid FOR UPDATE OF s`;
  return row!;
}

/** Which normal activation conditions are still missing (recorded with every decision). */
async function missingConditions(tx: Prisma.TransactionClient, subscriptionId: string) {
  const invoice = await tx.invoice.findUnique({ where: { subscriptionId }, select: { status: true } });
  const completed = await tx.installationJob.count({ where: { subscriptionId, status: InstallationJobStatus.COMPLETED } });
  return { paymentReceived: invoice?.status === InvoiceStatus.PAID, installationCompleted: completed > 0 };
}

/**
 * Office asks for a subscription to be activated without waiting for payment
 * and/or installation (e.g. a hospital that pays by bank transfer after go-live).
 */
export async function requestOverride(ctx: RequestContext, input: CreateOverrideInput) {
  const visible = await prisma.subscription.findFirst({
    where: { id: input.subscriptionId, customer: customerScopeFilter(ctx) },
    select: { id: true },
  });
  if (!visible) throw new NotFoundError('Subscription');

  try {
    const id = await prisma.$transaction(async (tx) => {
      const sub = await lockSubscription(tx, input.subscriptionId);
      if (sub.status !== SubscriptionStatus.PENDING) {
        throw new ConflictError(`Only pending subscriptions can be activated by override (this one is ${sub.status.toLowerCase()})`);
      }
      const conditions = await missingConditions(tx, input.subscriptionId);
      const pending = await tx.activationOverrideRequest.findFirst({
        where: { subscriptionId: input.subscriptionId, status: OverrideRequestStatus.PENDING },
        select: { id: true },
      });
      if (pending) throw new ConflictError('An override request for this subscription is already waiting for a decision', { overrideRequestId: pending.id });

      const created = await tx.activationOverrideRequest.create({
        data: { subscriptionId: input.subscriptionId, reason: input.reason, requestedById: ctx.actor.id },
        select: { id: true },
      });
      await recordAudit(tx, {
        actor: ctx.actor,
        action: 'activation_override.requested',
        entityType: 'activation_override_request',
        entityId: created.id,
        branchId: sub.branch_id,
        metadata: { subscriptionId: input.subscriptionId, reason: input.reason, ...conditions },
        requestId: ctx.requestId,
      });
      return created.id;
    });
    return findInScope(ctx, id);
  } catch (err) {
    // Backstop: partial unique index "one pending request per subscription".
    if (isUniqueViolation(err)) throw new ConflictError('An override request for this subscription is already waiting for a decision');
    throw err;
  }
}

export async function listOverrides(ctx: RequestContext, query: ListOverridesQuery) {
  const filters: Prisma.ActivationOverrideRequestWhereInput = {
    ...(query.status ? { status: query.status } : {}),
    ...(query.subscriptionId ? { subscriptionId: query.subscriptionId } : {}),
  };
  const where: Prisma.ActivationOverrideRequestWhereInput = { AND: [filters, overrideScope(ctx)] };
  const [rows, total] = await prisma.$transaction([
    prisma.activationOverrideRequest.findMany({
      where,
      select: overrideSelect,
      orderBy: [{ requestedAt: 'desc' }, { id: 'asc' }],
      ...toSkipTake(query),
    }),
    prisma.activationOverrideRequest.count({ where }),
  ]);
  return { items: rows.map(toOverrideDto), total };
}

export function getOverride(ctx: RequestContext, id: string) {
  return findInScope(ctx, id);
}

type Decision = { kind: 'approve'; input: ApproveOverrideInput } | { kind: 'reject'; input: RejectOverrideInput };

/**
 * Super Admin decision. Lock order: subscription -> override request, the same
 * subscription lock that payment webhooks, installation sync and cancellation
 * take, so a decision and an automatic activation can never both activate.
 */
async function decide(ctx: RequestContext, id: string, decision: Decision) {
  if (ctx.actor.role !== Role.SUPER_ADMIN) throw new ForbiddenError(); // defence in depth (route already checks)
  const visible = await prisma.activationOverrideRequest.findUnique({ where: { id }, select: { subscriptionId: true } });
  if (!visible) throw new NotFoundError('Activation override request');

  await prisma.$transaction(async (tx) => {
    const sub = await lockSubscription(tx, visible.subscriptionId);
    const [request] = await tx.$queryRaw<{ status: OverrideRequestStatus; requested_by_id: string; reason: string }[]>`
      SELECT status, requested_by_id, reason FROM activation_override_requests WHERE id = ${id}::uuid FOR UPDATE`;

    if (request!.status !== OverrideRequestStatus.PENDING) {
      throw new ConflictError(`This request was already ${request!.status.toLowerCase()}`);
    }
    // Four-eyes principle: nobody approves (or rejects) their own request.
    if (request!.requested_by_id === ctx.actor.id) {
      throw new ForbiddenError('You cannot decide on an override request you raised yourself');
    }

    const now = new Date();
    const conditions = await missingConditions(tx, visible.subscriptionId);

    if (decision.kind === 'approve') {
      if (sub.status !== SubscriptionStatus.PENDING) {
        // E.g. it activated automatically, or was cancelled, after the request was raised.
        throw new ConflictError(`The subscription is already ${sub.status.toLowerCase()}; reject this request instead`, {
          subscriptionStatus: sub.status,
        });
      }
      // Request first: the subscription's composite FK requires an existing request row.
      await tx.activationOverrideRequest.update({
        where: { id },
        data: { status: OverrideRequestStatus.APPROVED, decidedById: ctx.actor.id, decidedAt: now, decisionNote: decision.input.note ?? null },
      });
      const activated = await activate(tx, visible.subscriptionId, ctx, {
        type: ActivationType.OVERRIDE,
        overrideRequestId: id,
        auditMetadata: { approvedById: ctx.actor.id, requestedById: request!.requested_by_id, reason: request!.reason, ...conditions },
      });
      // Cannot happen while we hold the lock and saw PENDING; if it ever did, roll
      // back so the request is never APPROVED without an activated subscription.
      if (!activated) throw new Error('Override approval did not activate the subscription');
    } else {
      await tx.activationOverrideRequest.update({
        where: { id },
        data: { status: OverrideRequestStatus.REJECTED, decidedById: ctx.actor.id, decidedAt: now, decisionNote: decision.input.note },
      });
    }

    await recordAudit(tx, {
      actor: ctx.actor,
      action: decision.kind === 'approve' ? 'activation_override.approved' : 'activation_override.rejected',
      entityType: 'activation_override_request',
      entityId: id,
      branchId: sub.branch_id,
      metadata: { subscriptionId: visible.subscriptionId, note: decision.input.note ?? null, ...conditions },
      requestId: ctx.requestId,
    });
  });
  return findInScope(ctx, id);
}

export const approveOverride = (ctx: RequestContext, id: string, input: ApproveOverrideInput) => decide(ctx, id, { kind: 'approve', input });
export const rejectOverride = (ctx: RequestContext, id: string, input: RejectOverrideInput) => decide(ctx, id, { kind: 'reject', input });

import { z } from 'zod';
import { OverrideRequestStatus, Prisma } from '@prisma/client';
import { paginationQuery } from '../../lib/pagination';

export const overrideParams = z.object({ id: z.uuid() });

export const createOverrideBody = z
  .object({
    subscriptionId: z.uuid(),
    /** Why the subscription must be activated before payment and/or installation. */
    reason: z.string().trim().min(10, 'must explain the reason (at least 10 characters)').max(1000),
  })
  .strict();
export type CreateOverrideInput = z.infer<typeof createOverrideBody>;

export const approveOverrideBody = z.object({ note: z.string().trim().min(1).max(1000).optional() }).strict();
export type ApproveOverrideInput = z.infer<typeof approveOverrideBody>;

/** A rejection must say why, so the requester knows what to do next. */
export const rejectOverrideBody = z.object({ note: z.string().trim().min(3).max(1000) }).strict();
export type RejectOverrideInput = z.infer<typeof rejectOverrideBody>;

export const listOverridesQuery = paginationQuery.extend({
  status: z.enum(OverrideRequestStatus).optional(),
  subscriptionId: z.uuid().optional(),
});
export type ListOverridesQuery = z.infer<typeof listOverridesQuery>;

export const overrideSelect = {
  id: true,
  subscriptionId: true,
  status: true,
  reason: true,
  requestedAt: true,
  decidedAt: true,
  decisionNote: true,
  requestedBy: { select: { id: true, fullName: true, role: true } },
  decidedBy: { select: { id: true, fullName: true, role: true } },
  subscription: {
    select: {
      id: true,
      status: true,
      activationType: true,
      serviceNameSnapshot: true,
      planNameSnapshot: true,
      customer: { select: { id: true, fullName: true, branchId: true } },
      invoice: { select: { id: true, status: true } },
      // Only completed jobs matter for "is installation done?"
      installationJobs: { where: { status: 'COMPLETED' }, select: { id: true }, take: 1 },
    },
  },
} satisfies Prisma.ActivationOverrideRequestSelect;

type OverrideRow = Prisma.ActivationOverrideRequestGetPayload<{ select: typeof overrideSelect }>;

/**
 * Shapes a request for the API, adding what the approver needs to judge it:
 * which normal activation conditions are still missing right now.
 */
export function toOverrideDto(row: OverrideRow) {
  const { installationJobs, ...subscription } = row.subscription;
  return {
    ...row,
    subscription,
    conditions: {
      paymentReceived: subscription.invoice?.status === 'PAID',
      installationCompleted: installationJobs.length > 0,
    },
  };
}

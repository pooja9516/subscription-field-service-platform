import { z } from 'zod';
import { Prisma, SubscriptionStatus } from '@prisma/client';
import { paginationQuery } from '../../lib/pagination';

const MAX_DAYS_AHEAD = 90;

/** Today's date (UTC) as YYYY-MM-DD, plus an offset in days. */
function isoDay(offsetDays = 0): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

export const subscriptionParams = z.object({ id: z.uuid() });

/** A customer's requested installation day (YYYY-MM-DD), today .. today + 90 days. Shared with installation jobs. */
export const preferredInstallDateField = z
  .iso.date('must be a date in YYYY-MM-DD format')
  .refine((d) => d >= isoDay(0), 'must not be in the past')
  .refine((d) => d <= isoDay(MAX_DAYS_AHEAD), `must be within ${MAX_DAYS_AHEAD} days`);

export const createSubscriptionBody = z.object({
  /** Required for office staff; customers may omit it (their own record is used). */
  customerId: z.uuid().optional(),
  addressId: z.uuid(),
  planId: z.uuid(),
  preferredInstallDate: preferredInstallDateField.optional(),
});
export type CreateSubscriptionInput = z.infer<typeof createSubscriptionBody>;

export const cancelSubscriptionBody = z.object({
  reason: z.string().trim().min(3).max(500),
});
export type CancelSubscriptionInput = z.infer<typeof cancelSubscriptionBody>;

export const listSubscriptionsQuery = paginationQuery.extend({
  status: z.enum(SubscriptionStatus).optional(),
  customerId: z.uuid().optional(),
  addressId: z.uuid().optional(),
  serviceId: z.uuid().optional(),
});
export type ListSubscriptionsQuery = z.infer<typeof listSubscriptionsQuery>;

/** List view: the subscription with its snapshot and the state of invoice and installation. */
export const subscriptionSummarySelect = {
  id: true,
  customerId: true,
  addressId: true,
  planId: true,
  serviceId: true,
  status: true,
  planNameSnapshot: true,
  serviceNameSnapshot: true,
  priceMinorSnapshot: true,
  currencySnapshot: true,
  durationMonthsSnapshot: true,
  activationType: true,
  activatedAt: true,
  startDate: true,
  endDate: true,
  cancelledAt: true,
  createdAt: true,
  updatedAt: true,
  invoice: { select: { id: true, number: true, amountMinor: true, currency: true, status: true, paidAt: true } },
} satisfies Prisma.SubscriptionSelect;

/** Detail view: everything above plus terms, customer, address and all installation attempts. */
export const subscriptionDetailSelect = {
  ...subscriptionSummarySelect,
  termsSnapshot: true,
  cancellationReason: true,
  cancelledById: true,
  createdById: true,
  customer: { select: { id: true, fullName: true, branchId: true } },
  address: {
    select: { id: true, label: true, line1: true, line2: true, city: true, state: true, postalCode: true, country: true, archivedAt: true },
  },
  installationJobs: {
    select: {
      id: true,
      attemptNumber: true,
      status: true,
      version: true,
      preferredDate: true,
      scheduledAt: true,
      assignedEngineerId: true,
      completedAt: true,
      cancelledAt: true,
    },
    orderBy: { attemptNumber: 'asc' },
  },
} satisfies Prisma.SubscriptionSelect;

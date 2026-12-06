import { z } from 'zod';
import { InvoiceStatus, PaymentStatus, Prisma } from '@prisma/client';
import { paginationQuery } from '../../lib/pagination';

export const idParams = z.object({ id: z.uuid() });
const booleanQuery = z.enum(['true', 'false']).transform((v) => v === 'true');

/**
 * Client-generated key identifying ONE payment attempt (e.g. a UUID created when
 * the customer opens the pay screen). Re-sending the same key returns the same
 * payment; a new attempt after a failure must use a new key.
 */
export const idempotencyKeyHeader = z
  .string({ error: 'Idempotency-Key header is required' })
  .trim()
  .regex(/^[A-Za-z0-9_-]{8,100}$/, 'must be 8-100 characters: letters, digits, "-" or "_"');

export const listInvoicesQuery = paginationQuery.extend({
  status: z.enum(InvoiceStatus).optional(),
  customerId: z.uuid().optional(),
  subscriptionId: z.uuid().optional(),
});
export type ListInvoicesQuery = z.infer<typeof listInvoicesQuery>;

export const listPaymentsQuery = paginationQuery.extend({
  status: z.enum(PaymentStatus).optional(),
  invoiceId: z.uuid().optional(),
  refundRequired: booleanQuery.optional(),
});
export type ListPaymentsQuery = z.infer<typeof listPaymentsQuery>;

export const paymentSelect = {
  id: true,
  invoiceId: true,
  provider: true,
  providerPaymentId: true,
  status: true,
  amountMinor: true,
  currency: true,
  reportedAmountMinor: true,
  reportedCurrency: true,
  failureReason: true,
  refundRequired: true,
  refundReason: true,
  succeededAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.PaymentSelect;

export const invoiceSelect = {
  id: true,
  number: true,
  subscriptionId: true,
  amountMinor: true,
  currency: true,
  status: true,
  paidAt: true,
  paidByPaymentId: true,
  createdAt: true,
  updatedAt: true,
  subscription: {
    select: { id: true, status: true, planNameSnapshot: true, serviceNameSnapshot: true, customerId: true },
  },
} satisfies Prisma.InvoiceSelect;

type InvoiceRow = Prisma.InvoiceGetPayload<{ select: typeof invoiceSelect }>;

/** Adds the human-readable invoice number, e.g. 42 -> "INV-000042". */
export function toInvoiceDto<T extends Pick<InvoiceRow, 'number'>>(invoice: T) {
  return { ...invoice, displayNumber: `INV-${String(invoice.number).padStart(6, '0')}` };
}

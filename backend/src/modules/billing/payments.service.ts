import { InvoiceStatus, PaymentStatus, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import type { RequestContext } from '../../lib/context';
import { logger } from '../../lib/logger';
import { toSkipTake } from '../../lib/pagination';
import { isUniqueViolation } from '../../lib/prisma-errors';
import { ConflictError, NotFoundError, PaymentProviderError } from '../../lib/errors';
import { recordAudit } from '../audit/audit.service';
import { invoiceScope } from './invoices.service';
import { paymentSelect, type ListPaymentsQuery } from './billing.schemas';
import { paymentProvider } from './providers';

type PaymentDto = Prisma.PaymentGetPayload<{ select: typeof paymentSelect }>;

export interface CheckoutResult {
  payment: PaymentDto;
  checkoutUrl: string | null;
  /** true when an earlier request with the same Idempotency-Key is being returned. */
  replayed: boolean;
}

function assertPayable(status: InvoiceStatus): void {
  if (status === InvoiceStatus.PAID) throw new ConflictError('This invoice is already paid');
  if (status === InvoiceStatus.VOID) throw new ConflictError('This invoice is void and cannot be paid');
}

async function findByKey(invoiceId: string, idempotencyKey: string): Promise<PaymentDto | null> {
  return prisma.payment.findUnique({
    where: { invoiceId_idempotencyKey: { invoiceId, idempotencyKey } },
    select: paymentSelect,
  });
}

/**
 * Starts an online payment for an invoice.
 *
 * Rule: no database lock is held while calling the external provider (a slow
 * provider must never block other requests). Correctness comes instead from:
 *   - the provider call being idempotent for the same key,
 *   - re-checking the invoice under the subscription lock before inserting,
 *   - the UNIQUE (invoice_id, idempotency_key) constraint for concurrent duplicates.
 */
export async function startCheckout(ctx: RequestContext, invoiceId: string, idempotencyKey: string): Promise<CheckoutResult> {
  // 1. Scope + current state (no lock yet).
  const invoice = await prisma.invoice.findFirst({
    where: { AND: [{ id: invoiceId }, invoiceScope(ctx)] },
    select: {
      id: true, number: true, amountMinor: true, currency: true, status: true, subscriptionId: true,
      subscription: { select: { serviceNameSnapshot: true, planNameSnapshot: true, customer: { select: { branchId: true } } } },
    },
  });
  if (!invoice) throw new NotFoundError('Invoice');

  // 2. Idempotent replay: same key -> same payment, without calling the provider again.
  const existing = await findByKey(invoice.id, idempotencyKey);
  if (existing) return { payment: existing, checkoutUrl: null, replayed: true };

  assertPayable(invoice.status);

  // 3. Provider call, outside any transaction. Amount and currency come from OUR invoice.
  let providerResult;
  try {
    providerResult = await paymentProvider.createPayment({
      amountMinor: invoice.amountMinor,
      currency: invoice.currency,
      invoiceId: invoice.id,
      idempotencyKey,
      description: `${invoice.subscription.serviceNameSnapshot} - ${invoice.subscription.planNameSnapshot}`,
    });
  } catch (err) {
    logger.error({ err, requestId: ctx.requestId, invoiceId: invoice.id }, 'payment provider createPayment failed');
    throw new PaymentProviderError();
  }

  // 4. Record the payment under the subscription lock (same lock order as webhooks).
  try {
    const payment = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM subscriptions WHERE id = ${invoice.subscriptionId}::uuid FOR UPDATE`;
      const current = await tx.invoice.findUniqueOrThrow({ where: { id: invoice.id }, select: { status: true } });
      // The invoice may have been paid or voided (cancellation) while we called the provider.
      assertPayable(current.status);

      const created = await tx.payment.create({
        data: {
          invoiceId: invoice.id,
          provider: paymentProvider.name,
          providerPaymentId: providerResult.providerPaymentId,
          idempotencyKey,
          status: PaymentStatus.PENDING,
          amountMinor: invoice.amountMinor,
          currency: invoice.currency,
        },
        select: paymentSelect,
      });
      await recordAudit(tx, {
        actor: ctx.actor,
        action: 'payment.initiated',
        entityType: 'payment',
        entityId: created.id,
        branchId: invoice.subscription.customer.branchId,
        metadata: { invoiceId: invoice.id, provider: created.provider, amountMinor: created.amountMinor, currency: created.currency },
        requestId: ctx.requestId,
      });
      return created;
    });
    return { payment, checkoutUrl: providerResult.checkoutUrl, replayed: false };
  } catch (err) {
    // A concurrent request with the same key won the race: return its payment.
    if (isUniqueViolation(err)) {
      const winner = await findByKey(invoice.id, idempotencyKey);
      if (winner) return { payment: winner, checkoutUrl: null, replayed: true };
    }
    throw err;
  }
}

export async function listPayments(ctx: RequestContext, query: ListPaymentsQuery) {
  const filters: Prisma.PaymentWhereInput = {
    ...(query.status ? { status: query.status } : {}),
    ...(query.invoiceId ? { invoiceId: query.invoiceId } : {}),
    ...(query.refundRequired !== undefined ? { refundRequired: query.refundRequired } : {}),
  };
  const where: Prisma.PaymentWhereInput = { AND: [filters, { invoice: invoiceScope(ctx) }] };

  const [items, total] = await prisma.$transaction([
    prisma.payment.findMany({ where, select: paymentSelect, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], ...toSkipTake(query) }),
    prisma.payment.count({ where }),
  ]);
  return { items, total };
}

export async function getPayment(ctx: RequestContext, id: string) {
  const payment = await prisma.payment.findFirst({
    where: { AND: [{ id }, { invoice: invoiceScope(ctx) }] },
    select: paymentSelect,
  });
  if (!payment) throw new NotFoundError('Payment');
  return payment;
}

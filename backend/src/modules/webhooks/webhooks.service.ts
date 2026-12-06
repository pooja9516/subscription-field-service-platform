import { InvoiceStatus, PaymentEventResult, PaymentStatus, Prisma, SubscriptionStatus } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { logger } from '../../lib/logger';
import { isUniqueViolation } from '../../lib/prisma-errors';
import { BadRequestError, ConflictError, UnauthenticatedError } from '../../lib/errors';
import { recordAudit } from '../audit/audit.service';
import { tryActivate } from '../activation/activation.service';
import {
  paymentProvider,
  WebhookPayloadError,
  WebhookVerificationError,
  type WebhookEvent,
} from '../billing/providers';
import type { WebhookHeaders } from '../billing/providers/payment-provider';

export type WebhookResult = 'processed' | 'ignored' | 'flagged' | 'duplicate';

export interface WebhookResponse {
  eventId: string;
  result: WebhookResult;
}

/** What processing decided; turned into DB writes in one place. */
interface Decision {
  result: Exclude<WebhookResult, 'duplicate'>;
  note: string;
}

const RESULT_TO_DB: Record<Decision['result'], PaymentEventResult> = {
  processed: PaymentEventResult.PROCESSED,
  ignored: PaymentEventResult.IGNORED,
  flagged: PaymentEventResult.FLAGGED,
};

/**
 * Entry point for POST /webhooks/payments.
 *
 * Guarantees:
 *  - Only correctly signed, fresh requests are acted on or stored (401 otherwise).
 *  - Each provider event is applied at most once (UNIQUE provider_event_id).
 *  - All effects of one event (payment, invoice, inbox row, audit, activation)
 *    commit together or not at all, so a 500 can be retried safely.
 *  - Events are processed under the subscription row lock, the same lock that
 *    checkout, cancellation and installation completion take: no lost updates.
 */
export async function handlePaymentWebhook(rawBody: unknown, headers: WebhookHeaders, requestId: string): Promise<WebhookResponse> {
  // express.raw() leaves the body undefined for a non-JSON content type: treat
  // as empty, which then fails signature verification (never trust unsigned data).
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.alloc(0);

  try {
    paymentProvider.verifyWebhook(body, headers);
  } catch (err) {
    if (err instanceof WebhookVerificationError) {
      logger.warn({ requestId, reason: err.reason }, 'payment webhook rejected: verification failed');
      throw new UnauthenticatedError('Invalid webhook signature');
    }
    throw err;
  }

  let event: WebhookEvent;
  try {
    event = paymentProvider.parseWebhookEvent(body);
  } catch (err) {
    if (err instanceof WebhookPayloadError) throw new BadRequestError(err.reason);
    throw err;
  }

  const log = logger.child({ requestId, eventId: event.eventId, eventType: event.rawType });

  // Fast path for the common duplicate (provider retry): no locks needed.
  if (await eventExists(event.eventId)) {
    log.info('payment webhook duplicate ignored');
    return { eventId: event.eventId, result: 'duplicate' };
  }

  if (event.type === 'unknown') {
    // Stored (so we can see what the provider sends) but changes nothing.
    try {
      await prisma.paymentEvent.create({ data: inboxRow(event, null, { result: 'ignored', note: 'Unhandled event type' }) });
    } catch (err) {
      if (isUniqueViolation(err)) return { eventId: event.eventId, result: 'duplicate' };
      throw err;
    }
    log.info('payment webhook with unhandled type stored and ignored');
    return { eventId: event.eventId, result: 'ignored' };
  }

  const payment = await prisma.payment.findUnique({
    where: { provider_providerPaymentId: { provider: paymentProvider.name, providerPaymentId: event.providerPaymentId! } },
    select: { id: true, invoice: { select: { subscriptionId: true } } },
  });
  if (!payment) {
    // Possible when the webhook overtakes our own checkout insert. Not stored, so
    // the provider's automatic retry will be processed normally later.
    log.warn('payment webhook for unknown payment; asking provider to retry');
    throw new ConflictError('Payment not found yet; retry later');
  }

  try {
    const result = await prisma.$transaction((tx) =>
      applyEvent(tx, event, payment.id, payment.invoice.subscriptionId, requestId),
    );
    log.info({ result, paymentId: payment.id }, 'payment webhook handled');
    return { eventId: event.eventId, result };
  } catch (err) {
    // A concurrent delivery of the same event committed first.
    if (isUniqueViolation(err) && (await eventExists(event.eventId))) {
      log.info('payment webhook duplicate (concurrent delivery)');
      return { eventId: event.eventId, result: 'duplicate' };
    }
    throw err;
  }
}

async function eventExists(eventId: string): Promise<boolean> {
  const found = await prisma.paymentEvent.findUnique({
    where: { provider_providerEventId: { provider: paymentProvider.name, providerEventId: eventId } },
    select: { id: true },
  });
  return found !== null;
}

function inboxRow(event: WebhookEvent, paymentId: string | null, decision: Decision): Prisma.PaymentEventUncheckedCreateInput {
  return {
    provider: paymentProvider.name,
    providerEventId: event.eventId,
    eventType: event.rawType,
    paymentId,
    payload: event.payload as Prisma.InputJsonValue,
    result: RESULT_TO_DB[decision.result],
    resultNote: decision.note,
  };
}

async function applyEvent(
  tx: Prisma.TransactionClient,
  event: WebhookEvent,
  paymentId: string,
  subscriptionId: string,
  requestId: string,
): Promise<WebhookResult> {
  // Lock order (same everywhere): subscription -> invoice -> payment.
  await tx.$queryRaw`SELECT id FROM subscriptions WHERE id = ${subscriptionId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM invoices WHERE subscription_id = ${subscriptionId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM payments WHERE id = ${paymentId}::uuid FOR UPDATE`;

  // Re-check under the lock: a concurrent duplicate may have committed while we waited.
  const already = await tx.paymentEvent.findUnique({
    where: { provider_providerEventId: { provider: paymentProvider.name, providerEventId: event.eventId } },
    select: { id: true },
  });
  if (already) return 'duplicate';

  const payment = await tx.payment.findUniqueOrThrow({
    where: { id: paymentId },
    select: {
      id: true, status: true, amountMinor: true, currency: true,
      invoice: {
        select: {
          id: true, status: true, paidByPaymentId: true,
          subscription: { select: { id: true, status: true, customer: { select: { branchId: true } } } },
        },
      },
    },
  });
  const invoice = payment.invoice;
  const subscription = invoice.subscription;
  const branchId = subscription.customer.branchId;
  const audit = (action: string, metadata: Prisma.InputJsonObject) =>
    recordAudit(tx, { actor: null, action, entityType: 'payment', entityId: payment.id, branchId, metadata: { eventId: event.eventId, invoiceId: invoice.id, ...metadata }, requestId });

  let decision: Decision;

  if (event.type === 'payment.failed') {
    if (payment.status === PaymentStatus.PENDING) {
      const failureReason = event.failureReason?.slice(0, 500) ?? 'Payment failed';
      await tx.payment.update({ where: { id: payment.id }, data: { status: PaymentStatus.FAILED, failureReason } });
      await audit('payment.failed', { failureReason });
      decision = { result: 'processed', note: 'Payment marked failed; invoice stays open for a new attempt' };
    } else {
      // A success (or mismatch) is final; a late or out-of-order failure must not undo it.
      decision = { result: 'ignored', note: `Failure ignored: payment is already ${payment.status}` };
    }
  } else if (payment.status === PaymentStatus.SUCCEEDED || payment.status === PaymentStatus.AMOUNT_MISMATCH) {
    // Same payment reported successful again under a new event id: nothing new to apply.
    decision = { result: 'ignored', note: `Success ignored: payment is already ${payment.status}` };
  } else {
    // payment.succeeded on a PENDING payment, or a FAILED one (late success after
    // a failure report: the money was taken, so we must record it).
    const reported = { reportedAmountMinor: event.amountMinor!, reportedCurrency: event.currency! };
    const now = new Date();

    if (reported.reportedAmountMinor !== payment.amountMinor || reported.reportedCurrency !== payment.currency) {
      const refundReason = `Provider reported ${reported.reportedAmountMinor} ${reported.reportedCurrency}, expected ${payment.amountMinor} ${payment.currency}`;
      await tx.payment.update({
        where: { id: payment.id },
        data: { status: PaymentStatus.AMOUNT_MISMATCH, ...reported, refundRequired: true, refundReason },
      });
      await audit('payment.flagged', { reason: 'amount_mismatch', expectedAmountMinor: payment.amountMinor, expectedCurrency: payment.currency, ...reported });
      decision = { result: 'flagged', note: `Amount/currency mismatch; invoice not paid. ${refundReason}` };
    } else {
      await tx.payment.update({
        where: { id: payment.id },
        data: { status: PaymentStatus.SUCCEEDED, succeededAt: now, ...reported, failureReason: null },
      });

      // PENDING: normal flow. ACTIVE with an open invoice: activated early by an
      // approved override; the customer now pays as agreed, so this settles it.
      const settleable =
        invoice.status === InvoiceStatus.OPEN &&
        (subscription.status === SubscriptionStatus.PENDING || subscription.status === SubscriptionStatus.ACTIVE);
      if (settleable) {
        await tx.invoice.update({
          where: { id: invoice.id },
          data: { status: InvoiceStatus.PAID, paidAt: now, paidByPaymentId: payment.id },
        });
        await audit('payment.succeeded', { amountMinor: payment.amountMinor, currency: payment.currency, invoiceStatus: InvoiceStatus.PAID });
        const activated = await tryActivate(tx, subscription.id, { actor: null, requestId });
        decision = {
          result: 'processed',
          note: activated ? 'Invoice paid; subscription activated' : 'Invoice paid; waiting for installation to activate',
        };
      } else {
        // Money arrived but cannot be applied: cancelled/void, or already paid by another payment.
        const refundReason =
          invoice.status === InvoiceStatus.PAID
            ? 'Invoice was already paid by another payment'
            : `Payment received after the subscription was ${subscription.status.toLowerCase()}`;
        await tx.payment.update({ where: { id: payment.id }, data: { refundRequired: true, refundReason } });
        await audit('payment.flagged', {
          reason: invoice.status === InvoiceStatus.PAID ? 'duplicate_payment' : 'paid_after_cancellation',
          invoiceStatus: invoice.status,
          subscriptionStatus: subscription.status,
        });
        decision = { result: 'flagged', note: `${refundReason}; refund required` };
      }
    }
  }

  await tx.paymentEvent.create({ data: inboxRow(event, payment.id, decision) });
  return decision.result;
}

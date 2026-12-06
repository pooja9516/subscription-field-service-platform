import { randomBytes } from 'node:crypto';
import { env } from '../../config/env';
import { logger } from '../../lib/logger';
import type { RequestContext } from '../../lib/context';
import { BadRequestError } from '../../lib/errors';
import { getPayment } from '../billing/payments.service';
import { paymentProvider } from '../billing/providers';
import { MockPaymentProvider } from '../billing/providers/mock.provider';
import type { SimulateBody } from './webhooks.schemas';

export interface DeliveryResult {
  status: number;
  result: string | null;
}

export interface SimulationResult {
  eventId: string;
  eventType: string;
  scheduled: boolean;
  deliveries: DeliveryResult[];
}

/**
 * DEMO ONLY. Plays the role of the payment provider: builds the event the
 * provider would send, signs it with the shared secret, and POSTs it to our own
 * webhook endpoint over real HTTP. So the full production path (raw body,
 * signature, inbox, locking) is exercised, not a shortcut.
 *
 * The target URL comes from configuration or the loopback interface, never from
 * request headers (a Host header could otherwise point it at another server: SSRF).
 */
export async function simulatePayment(
  ctx: RequestContext,
  paymentId: string,
  input: SimulateBody,
  localPort: number | undefined,
): Promise<SimulationResult> {
  if (!(paymentProvider instanceof MockPaymentProvider)) throw new BadRequestError('Simulator works only with the mock provider');
  const provider = paymentProvider;

  const payment = await getPayment(ctx, paymentId); // scope check: 404 if not yours

  const eventId = `evt_sim_${randomBytes(12).toString('hex')}`;
  const eventType = input.outcome === 'failure' ? 'payment.failed' : 'payment.succeeded';
  const wrongAmount = payment.amountMinor > 100 ? payment.amountMinor - 100 : payment.amountMinor + 100;
  const data =
    input.outcome === 'failure'
      ? { paymentId: payment.providerPaymentId, failureReason: input.failureReason ?? 'Card declined (simulated)' }
      : {
          paymentId: payment.providerPaymentId,
          amountMinor: input.outcome === 'amount_mismatch' ? wrongAmount : payment.amountMinor,
          currency: payment.currency,
        };
  const body = JSON.stringify({ id: eventId, type: eventType, created: Math.floor(Date.now() / 1000), data });

  const url = env.MOCK_PROVIDER_WEBHOOK_URL ?? `http://127.0.0.1:${localPort ?? env.PORT}/api/v1/webhooks/payments`;

  const deliverOnce = async (): Promise<DeliveryResult> => {
    // Each delivery is signed with a fresh timestamp, like a real provider retry.
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...provider.signWebhook(body) },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await response.json().catch(() => null)) as { data?: { result?: string } } | null;
    return { status: response.status, result: json?.data?.result ?? null };
  };
  const deliverAll = () => Promise.all(Array.from({ length: input.deliveries }, deliverOnce));

  logger.info({ requestId: ctx.requestId, eventId, eventType, paymentId, deliveries: input.deliveries, delaySeconds: input.delaySeconds }, 'simulating provider webhook');

  if (input.delaySeconds > 0) {
    const timer = setTimeout(() => {
      deliverAll().catch((err: unknown) => logger.error({ err, eventId }, 'simulated webhook delivery failed'));
    }, input.delaySeconds * 1000);
    timer.unref(); // never keep the process alive just for a demo delivery
    return { eventId, eventType, scheduled: true, deliveries: [] };
  }

  return { eventId, eventType, scheduled: false, deliveries: await deliverAll() };
}

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  WebhookPayloadError,
  WebhookVerificationError,
  type CreatePaymentRequest,
  type CreatePaymentResult,
  type PaymentProvider,
  type WebhookEvent,
  type WebhookHeaders,
} from './payment-provider';

export const WEBHOOK_TIMESTAMP_HEADER = 'x-webhook-timestamp';
export const WEBHOOK_SIGNATURE_HEADER = 'x-webhook-signature';

const eventSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/, 'invalid event id'),
  type: z.string().min(1).max(60),
  data: z
    .object({
      paymentId: z.string().min(1).max(100).optional(),
      amountMinor: z.number().int().min(0).max(2_147_483_647).optional(),
      currency: z.string().regex(/^[A-Z]{3}$/, 'currency must be a 3-letter code').optional(),
      failureReason: z.string().max(500).optional(),
    })
    .optional(),
});

function header(headers: WebhookHeaders, name: string): string | undefined {
  const value = headers[name];
  return Array.isArray(value) ? undefined : value; // a repeated header is suspicious: treat as missing
}

/**
 * Mock payment provider (clearly a stand-in, see README "Known limitations").
 *
 * It behaves like a real provider where it matters for our correctness:
 *  - createPayment is idempotent: the same (invoice, idempotency key) always
 *    yields the same provider payment id, without needing any stored state.
 *  - outcomes arrive later as webhooks signed the same way Stripe/Razorpay do:
 *      X-Webhook-Timestamp: <unix seconds>
 *      X-Webhook-Signature: v1=<hex HMAC-SHA256(secret, "<timestamp>.<raw body>")>
 *    Signing the timestamp too means an attacker cannot replay an old,
 *    validly-signed webhook with a new timestamp.
 */
export class MockPaymentProvider implements PaymentProvider {
  readonly name = 'mock';

  constructor(
    private readonly webhookSecret: string,
    private readonly toleranceSeconds: number,
  ) {}

  async createPayment(request: CreatePaymentRequest): Promise<CreatePaymentResult> {
    const digest = createHash('sha256')
      .update(`${request.invoiceId}:${request.idempotencyKey}`)
      .digest('hex')
      .slice(0, 24);
    const providerPaymentId = `mock_pay_${digest}`;
    return { providerPaymentId, checkoutUrl: `https://mock-payments.invalid/checkout/${providerPaymentId}` };
  }

  /** The provider side: what the mock "sends". Used by the simulator and tests. */
  signWebhook(rawBody: Buffer | string, timestampSeconds: number = Math.floor(Date.now() / 1000)): Record<string, string> {
    return {
      [WEBHOOK_TIMESTAMP_HEADER]: String(timestampSeconds),
      [WEBHOOK_SIGNATURE_HEADER]: `v1=${this.hmac(String(timestampSeconds), rawBody)}`,
    };
  }

  verifyWebhook(rawBody: Buffer, headers: WebhookHeaders, now: Date = new Date()): void {
    const timestamp = header(headers, WEBHOOK_TIMESTAMP_HEADER);
    const signature = header(headers, WEBHOOK_SIGNATURE_HEADER);
    if (!timestamp || !signature) throw new WebhookVerificationError('missing signature headers');
    if (!/^\d{1,12}$/.test(timestamp)) throw new WebhookVerificationError('malformed timestamp');

    const match = /^v1=([0-9a-f]{64})$/.exec(signature);
    if (!match) throw new WebhookVerificationError('malformed signature');

    // Check the signature BEFORE trusting the timestamp for anything else.
    const expected = Buffer.from(this.hmac(timestamp, rawBody), 'hex');
    const received = Buffer.from(match[1]!, 'hex');
    // Constant-time compare: a normal === leaks how many leading bytes matched.
    if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
      throw new WebhookVerificationError('signature mismatch');
    }

    const ageSeconds = Math.abs(Math.floor(now.getTime() / 1000) - Number(timestamp));
    if (ageSeconds > this.toleranceSeconds) throw new WebhookVerificationError('timestamp outside tolerance');
  }

  parseWebhookEvent(rawBody: Buffer): WebhookEvent {
    let json: unknown;
    try {
      json = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new WebhookPayloadError('body is not valid JSON');
    }
    const parsed = eventSchema.safeParse(json);
    if (!parsed.success) throw new WebhookPayloadError(parsed.error.issues[0]?.message ?? 'invalid event');
    const { id, type, data } = parsed.data;

    const normalisedType = type === 'payment.succeeded' || type === 'payment.failed' ? type : 'unknown';
    if (normalisedType !== 'unknown' && !data?.paymentId) throw new WebhookPayloadError('data.paymentId is required');
    if (normalisedType === 'payment.succeeded' && (data?.amountMinor === undefined || data.currency === undefined)) {
      throw new WebhookPayloadError('data.amountMinor and data.currency are required');
    }

    return {
      eventId: id,
      type: normalisedType,
      rawType: type,
      providerPaymentId: data?.paymentId ?? null,
      amountMinor: data?.amountMinor ?? null,
      currency: data?.currency ?? null,
      failureReason: data?.failureReason ?? null,
      payload: json,
    };
  }

  private hmac(timestamp: string, rawBody: Buffer | string): string {
    return createHmac('sha256', this.webhookSecret).update(`${timestamp}.`).update(rawBody).digest('hex');
  }
}

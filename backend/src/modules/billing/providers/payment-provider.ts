/**
 * The contract every payment provider adapter implements. Business logic only
 * talks to this interface, so replacing the mock with Stripe or Razorpay means
 * writing one new adapter, not changing invoices, payments or activation.
 */
export interface CreatePaymentRequest {
  /** Amount in minor units, always taken from our invoice, never from the client. */
  amountMinor: number;
  currency: string;
  /** Our invoice id; providers echo it back in webhooks as metadata. */
  invoiceId: string;
  /**
   * Forwarded to the provider. Providers return the SAME payment for a repeated
   * key, so a retried or duplicated checkout can never charge twice.
   */
  idempotencyKey: string;
  description: string;
}

export interface CreatePaymentResult {
  providerPaymentId: string;
  /** Where the customer completes payment (hosted checkout page). */
  checkoutUrl: string;
}

/** Provider-neutral webhook event: each adapter maps its own format onto this. */
export interface WebhookEvent {
  /** Provider's unique event id: our idempotency key for the webhook inbox. */
  eventId: string;
  /** Normalised type. Anything we do not handle is 'unknown' (stored, ignored). */
  type: 'payment.succeeded' | 'payment.failed' | 'unknown';
  /** The provider's original type string, kept for the inbox record. */
  rawType: string;
  providerPaymentId: string | null;
  /** What the provider says was actually charged. */
  amountMinor: number | null;
  currency: string | null;
  failureReason: string | null;
  /** The parsed body, stored for investigation. */
  payload: unknown;
}

/** Signature missing, malformed, wrong, or outside the allowed time window. */
export class WebhookVerificationError extends Error {
  constructor(public readonly reason: string) {
    super(`Webhook verification failed: ${reason}`);
    this.name = 'WebhookVerificationError';
  }
}

/** Signed correctly but the body is not a valid event (provider bug). */
export class WebhookPayloadError extends Error {
  constructor(public readonly reason: string) {
    super(`Invalid webhook payload: ${reason}`);
    this.name = 'WebhookPayloadError';
  }
}

export type WebhookHeaders = Record<string, string | string[] | undefined>;

export interface PaymentProvider {
  readonly name: string;
  createPayment(request: CreatePaymentRequest): Promise<CreatePaymentResult>;
  /**
   * Proves the request came from the provider and is fresh. Must run on the RAW
   * body bytes (re-serialised JSON would change the bytes and break the HMAC).
   * Throws WebhookVerificationError.
   */
  verifyWebhook(rawBody: Buffer, headers: WebhookHeaders, now?: Date): void;
  /** Call only after verifyWebhook. Throws WebhookPayloadError. */
  parseWebhookEvent(rawBody: Buffer): WebhookEvent;
}

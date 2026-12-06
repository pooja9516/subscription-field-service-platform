import { env } from '../../../config/env';
import { MockPaymentProvider } from './mock.provider';
import type { PaymentProvider } from './payment-provider';

/** The configured provider (PAYMENT_PROVIDER). One instance per process. */
export const paymentProvider: PaymentProvider = (() => {
  switch (env.PAYMENT_PROVIDER) {
    case 'mock':
      return new MockPaymentProvider(env.PAYMENT_WEBHOOK_SECRET, env.PAYMENT_WEBHOOK_TOLERANCE_SECONDS);
  }
})();

export type { PaymentProvider, WebhookEvent } from './payment-provider';
export { WebhookPayloadError, WebhookVerificationError } from './payment-provider';

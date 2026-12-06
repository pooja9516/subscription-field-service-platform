import { createHmac } from 'node:crypto';
import { MockPaymentProvider } from '../../src/modules/billing/providers/mock.provider';
import { WebhookPayloadError, WebhookVerificationError } from '../../src/modules/billing/providers/payment-provider';

const SECRET = 'unit-test-webhook-secret-32-characters!!';
const provider = new MockPaymentProvider(SECRET, 300);

describe('MockPaymentProvider.createPayment', () => {
  const base = { amountMinor: 600000, currency: 'INR', invoiceId: 'inv-1', idempotencyKey: 'key-aaaa-1', description: 'x' };

  it('is idempotent: the same invoice + key always gives the same provider payment', async () => {
    const a = await provider.createPayment(base);
    const b = await provider.createPayment(base);
    expect(a).toEqual(b);
    expect(a.providerPaymentId).toMatch(/^mock_pay_[0-9a-f]{24}$/);
  });

  it('gives a different payment for a new key or another invoice', async () => {
    const a = await provider.createPayment(base);
    const newKey = await provider.createPayment({ ...base, idempotencyKey: 'key-aaaa-2' });
    const otherInvoice = await provider.createPayment({ ...base, invoiceId: 'inv-2' });
    expect(new Set([a.providerPaymentId, newKey.providerPaymentId, otherInvoice.providerPaymentId]).size).toBe(3);
  });
});

describe('MockPaymentProvider.verifyWebhook', () => {
  const body = Buffer.from('{"id":"evt_1","type":"payment.succeeded","data":{"paymentId":"p","amountMinor":1,"currency":"INR"}}');
  const now = new Date('2026-12-04T10:00:00Z');
  const ts = Math.floor(now.getTime() / 1000);
  const verify = (b: Buffer, headers: Record<string, string | string[] | undefined>, at = now) => () =>
    provider.verifyWebhook(b, headers, at);

  it('accepts a correctly signed, fresh webhook', () => {
    expect(verify(body, provider.signWebhook(body, ts))).not.toThrow();
  });

  it('matches an independently computed HMAC of "<timestamp>.<raw body>"', () => {
    const expected = createHmac('sha256', SECRET).update(`${ts}.${body.toString()}`).digest('hex');
    expect(provider.signWebhook(body, ts)['x-webhook-signature']).toBe(`v1=${expected}`);
  });

  it('rejects a tampered body (e.g. amount changed by one character)', () => {
    const headers = provider.signWebhook(body, ts);
    const tampered = Buffer.from(body.toString().replace('"amountMinor":1', '"amountMinor":9'));
    expect(verify(tampered, headers)).toThrow(/signature mismatch/);
  });

  it('rejects a signature made with another secret', () => {
    const other = new MockPaymentProvider('another-secret-that-is-32-chars-long!!', 300);
    expect(verify(body, other.signWebhook(body, ts))).toThrow(WebhookVerificationError);
  });

  it('rejects a replayed old signature with a changed timestamp', () => {
    const headers = provider.signWebhook(body, ts);
    expect(verify(body, { ...headers, 'x-webhook-timestamp': String(ts + 1) })).toThrow(/signature mismatch/);
  });

  it('rejects stale and future timestamps outside the tolerance, accepts at the edge', () => {
    expect(verify(body, provider.signWebhook(body, ts - 301))).toThrow(/tolerance/);
    expect(verify(body, provider.signWebhook(body, ts + 301))).toThrow(/tolerance/);
    expect(verify(body, provider.signWebhook(body, ts - 300))).not.toThrow();
  });

  it.each([
    ['missing headers', {}],
    ['missing signature', { 'x-webhook-timestamp': '1' }],
    ['non-numeric timestamp', { 'x-webhook-timestamp': '1e9', 'x-webhook-signature': `v1=${'a'.repeat(64)}` }],
    ['wrong scheme', { 'x-webhook-timestamp': '1', 'x-webhook-signature': `v0=${'a'.repeat(64)}` }],
    ['short signature', { 'x-webhook-timestamp': '1', 'x-webhook-signature': 'v1=abcd' }],
    ['repeated header', { 'x-webhook-timestamp': ['1', '2'], 'x-webhook-signature': `v1=${'a'.repeat(64)}` }],
  ])('rejects %s', (_label, headers) => {
    expect(verify(body, headers)).toThrow(WebhookVerificationError);
  });
});

describe('MockPaymentProvider.parseWebhookEvent', () => {
  const parse = (value: unknown) => provider.parseWebhookEvent(Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)));

  it('normalises a success event', () => {
    const event = parse({ id: 'evt_1', type: 'payment.succeeded', data: { paymentId: 'p1', amountMinor: 500, currency: 'INR' } });
    expect(event).toMatchObject({ eventId: 'evt_1', type: 'payment.succeeded', providerPaymentId: 'p1', amountMinor: 500, currency: 'INR' });
  });

  it('maps unhandled types to "unknown" but keeps the raw type', () => {
    expect(parse({ id: 'evt_2', type: 'payout.created' })).toMatchObject({ type: 'unknown', rawType: 'payout.created' });
  });

  it.each([
    ['invalid JSON', '{not json'],
    ['missing id', { type: 'payment.failed', data: { paymentId: 'p' } }],
    ['success without amount', { id: 'e', type: 'payment.succeeded', data: { paymentId: 'p', currency: 'INR' } }],
    ['failure without payment id', { id: 'e', type: 'payment.failed', data: {} }],
    ['lower-case currency', { id: 'e', type: 'payment.succeeded', data: { paymentId: 'p', amountMinor: 1, currency: 'inr' } }],
    ['fractional amount', { id: 'e', type: 'payment.succeeded', data: { paymentId: 'p', amountMinor: 1.5, currency: 'INR' } }],
  ])('rejects %s', (_label, value) => {
    expect(() => parse(value)).toThrow(WebhookPayloadError);
  });
});

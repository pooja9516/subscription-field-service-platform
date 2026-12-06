import type { Request, Response } from 'express';
import { sendData } from '../../lib/http';
import { contextFrom } from '../../lib/context';
import { handlePaymentWebhook } from './webhooks.service';
import { simulatePayment } from './mock-simulator.service';
import type { SimulateBody } from './webhooks.schemas';

/**
 * POST /webhooks/payments: public (no JWT). The signature is the authentication.
 * 200 for every event we have durably handled (including duplicates and ignored
 * ones) so the provider stops retrying; non-2xx only when a retry can help.
 */
export async function paymentWebhook(req: Request, res: Response): Promise<void> {
  const outcome = await handlePaymentWebhook(req.body, req.headers, req.id);
  sendData(res, { received: true, ...outcome });
}

/** POST /dev/mock-payments/:id/simulate (demo only, disabled unless ENABLE_PAYMENT_SIMULATOR=true). */
export async function simulate(req: Request, res: Response): Promise<void> {
  const localPort = req.socket.localPort;
  const result = await simulatePayment(contextFrom(req), req.params.id as string, req.body as SimulateBody, localPort);
  sendData(res, result, result.scheduled ? 202 : 200);
}

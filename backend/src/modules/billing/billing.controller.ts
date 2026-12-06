import type { Request, Response } from 'express';
import { contextFrom } from '../../lib/context';
import { sendData, validatedQuery } from '../../lib/http';
import { ValidationError } from '../../lib/errors';
import * as invoices from './invoices.service';
import * as payments from './payments.service';
import { idempotencyKeyHeader, type ListInvoicesQuery, type ListPaymentsQuery } from './billing.schemas';

const id = (req: Request) => req.params.id as string;

export async function listInvoices(req: Request, res: Response): Promise<void> {
  const query = validatedQuery<ListInvoicesQuery>(req);
  const { items, total } = await invoices.listInvoices(contextFrom(req), query);
  sendData(res, items, 200, { page: query.page, pageSize: query.pageSize, total });
}

export async function getInvoice(req: Request, res: Response): Promise<void> {
  sendData(res, await invoices.getInvoice(contextFrom(req), id(req)));
}

/**
 * POST /invoices/:id/payments. The body is ignored on purpose: amount and
 * currency always come from the invoice in our database.
 * 201 = new payment; 200 + `Idempotent-Replayed: true` = earlier result for this key.
 */
export async function checkout(req: Request, res: Response): Promise<void> {
  const key = idempotencyKeyHeader.safeParse(req.header('idempotency-key'));
  if (!key.success) {
    throw new ValidationError([
      { location: 'headers', path: 'Idempotency-Key', message: key.error.issues[0]?.message ?? 'is invalid' },
    ]);
  }
  const result = await payments.startCheckout(contextFrom(req), id(req), key.data);
  if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
  sendData(res, { payment: result.payment, checkoutUrl: result.checkoutUrl }, result.replayed ? 200 : 201);
}

export async function listPayments(req: Request, res: Response): Promise<void> {
  const query = validatedQuery<ListPaymentsQuery>(req);
  const { items, total } = await payments.listPayments(contextFrom(req), query);
  sendData(res, items, 200, { page: query.page, pageSize: query.pageSize, total });
}

export async function getPayment(req: Request, res: Response): Promise<void> {
  sendData(res, await payments.getPayment(contextFrom(req), id(req)));
}

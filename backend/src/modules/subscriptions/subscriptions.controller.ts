import type { Request, Response } from 'express';
import { contextFrom } from '../../lib/context';
import { sendData, validatedQuery } from '../../lib/http';
import * as subscriptions from './subscriptions.service';
import type { CancelSubscriptionInput, CreateSubscriptionInput, ListSubscriptionsQuery } from './subscriptions.schemas';

const id = (req: Request) => req.params.id as string;

export async function purchase(req: Request, res: Response): Promise<void> {
  sendData(res, await subscriptions.purchaseSubscription(contextFrom(req), req.body as CreateSubscriptionInput), 201);
}

export async function list(req: Request, res: Response): Promise<void> {
  const query = validatedQuery<ListSubscriptionsQuery>(req);
  const { items, total } = await subscriptions.listSubscriptions(contextFrom(req), query);
  sendData(res, items, 200, { page: query.page, pageSize: query.pageSize, total });
}

export async function getById(req: Request, res: Response): Promise<void> {
  sendData(res, await subscriptions.getSubscription(contextFrom(req), id(req)));
}

export async function cancel(req: Request, res: Response): Promise<void> {
  sendData(res, await subscriptions.cancelSubscription(contextFrom(req), id(req), req.body as CancelSubscriptionInput));
}

export async function expireDue(req: Request, res: Response): Promise<void> {
  sendData(res, await subscriptions.expireDueSubscriptions(contextFrom(req)));
}

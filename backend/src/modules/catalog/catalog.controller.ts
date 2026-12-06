import type { Request, Response } from 'express';
import { contextFrom } from '../../lib/context';
import { sendData, validatedQuery } from '../../lib/http';
import * as catalog from './catalog.service';
import type {
  CreatePlanInput,
  CreateServiceInput,
  ListPlansQuery,
  ListServicesQuery,
  UpdatePlanInput,
  UpdateServiceInput,
} from './catalog.schemas';

const id = (req: Request) => req.params.id as string;

export async function listServices(req: Request, res: Response): Promise<void> {
  const query = validatedQuery<ListServicesQuery>(req);
  const { items, total } = await catalog.listServices(contextFrom(req), query);
  sendData(res, items, 200, { page: query.page, pageSize: query.pageSize, total });
}

export async function getService(req: Request, res: Response): Promise<void> {
  sendData(res, await catalog.getService(contextFrom(req), id(req)));
}

export async function createService(req: Request, res: Response): Promise<void> {
  sendData(res, await catalog.createService(contextFrom(req), req.body as CreateServiceInput), 201);
}

export async function updateService(req: Request, res: Response): Promise<void> {
  sendData(res, await catalog.updateService(contextFrom(req), id(req), req.body as UpdateServiceInput));
}

export async function listPlans(req: Request, res: Response): Promise<void> {
  const query = validatedQuery<ListPlansQuery>(req);
  const { items, total } = await catalog.listPlans(contextFrom(req), query);
  sendData(res, items, 200, { page: query.page, pageSize: query.pageSize, total });
}

export async function getPlan(req: Request, res: Response): Promise<void> {
  sendData(res, await catalog.getPlan(contextFrom(req), id(req)));
}

export async function createPlan(req: Request, res: Response): Promise<void> {
  sendData(res, await catalog.createPlan(contextFrom(req), req.body as CreatePlanInput), 201);
}

export async function updatePlan(req: Request, res: Response): Promise<void> {
  sendData(res, await catalog.updatePlan(contextFrom(req), id(req), req.body as UpdatePlanInput));
}

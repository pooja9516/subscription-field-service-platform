import type { Request, Response } from 'express';
import { contextFrom } from '../../lib/context';
import { sendData, validatedQuery } from '../../lib/http';
import * as branchesService from './branches.service';
import type { CreateBranchInput, ListBranchesQuery, UpdateBranchInput } from './branches.schemas';

export async function listPublic(_req: Request, res: Response): Promise<void> {
  sendData(res, await branchesService.listPublicBranches());
}

export async function list(req: Request, res: Response): Promise<void> {
  const query = validatedQuery<ListBranchesQuery>(req);
  const { items, total } = await branchesService.listBranches(contextFrom(req), query);
  sendData(res, items, 200, { page: query.page, pageSize: query.pageSize, total });
}

export async function getById(req: Request, res: Response): Promise<void> {
  sendData(res, await branchesService.getBranch(contextFrom(req), req.params.id as string));
}

export async function create(req: Request, res: Response): Promise<void> {
  sendData(res, await branchesService.createBranch(contextFrom(req), req.body as CreateBranchInput), 201);
}

export async function update(req: Request, res: Response): Promise<void> {
  sendData(res, await branchesService.updateBranch(contextFrom(req), req.params.id as string, req.body as UpdateBranchInput));
}

import type { Request, Response } from 'express';
import { contextFrom } from '../../lib/context';
import { sendData, validatedQuery } from '../../lib/http';
import * as usersService from './users.service';
import type { CreateUserInput, ListUsersQuery, UpdateUserInput } from './users.schemas';


export async function create(req: Request, res: Response): Promise<void> {
  const user = await usersService.createStaffUser(contextFrom(req), req.body as CreateUserInput);
  sendData(res, user, 201);
}

export async function list(req: Request, res: Response): Promise<void> {
  const query = validatedQuery<ListUsersQuery>(req);
  const { items, total } = await usersService.listUsers(contextFrom(req), query);
  sendData(res, items, 200, { page: query.page, pageSize: query.pageSize, total });
}

export async function getById(req: Request, res: Response): Promise<void> {
  sendData(res, await usersService.getUser(contextFrom(req), req.params.id as string));
}

export async function update(req: Request, res: Response): Promise<void> {
  const user = await usersService.updateUser(contextFrom(req), req.params.id as string, req.body as UpdateUserInput);
  sendData(res, user);
}

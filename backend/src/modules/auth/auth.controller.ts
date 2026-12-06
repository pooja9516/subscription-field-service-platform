import type { Request, Response } from 'express';
import { contextFrom } from '../../lib/context';
import { sendData } from '../../lib/http';
import * as authService from './auth.service';
import type { ChangePasswordInput, LoginInput, RegisterInput } from './auth.schemas';

export async function register(req: Request, res: Response): Promise<void> {
  sendData(res, await authService.register(req.body as RegisterInput, req.id), 201);
}

export async function login(req: Request, res: Response): Promise<void> {
  sendData(res, await authService.login(req.body as LoginInput, req.id));
}

export async function me(req: Request, res: Response): Promise<void> {
  sendData(res, await authService.getProfile(contextFrom(req)));
}

export async function changePassword(req: Request, res: Response): Promise<void> {
  await authService.changePassword(contextFrom(req), req.body as ChangePasswordInput);
  res.status(204).end();
}

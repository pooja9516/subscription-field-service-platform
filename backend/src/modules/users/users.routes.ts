import { Router } from 'express';
import { Role } from '@prisma/client';
import { authenticate } from '../../middleware/authenticate';
import { requireRole } from '../../middleware/authorize';
import { validate } from '../../middleware/validate';
import * as controller from './users.controller';
import { createUserBody, idParams, listUsersQuery, updateUserBody } from './users.schemas';

export const usersRouter = Router();

// Staff management: Super Admin (all branches) and Branch Admin (own branch, engineers only).
usersRouter.use(authenticate, requireRole(Role.SUPER_ADMIN, Role.BRANCH_ADMIN));

usersRouter.post('/', validate({ body: createUserBody }), controller.create);
usersRouter.get('/', validate({ query: listUsersQuery }), controller.list);
usersRouter.get('/:id', validate({ params: idParams }), controller.getById);
usersRouter.patch('/:id', validate({ params: idParams, body: updateUserBody }), controller.update);

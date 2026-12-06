import { Router } from 'express';
import { Role } from '@prisma/client';
import { authenticate } from '../../middleware/authenticate';
import { requireRole } from '../../middleware/authorize';
import { validate } from '../../middleware/validate';
import { idParams } from '../users/users.schemas';
import * as controller from './branches.controller';
import { createBranchBody, listBranchesQuery, updateBranchBody } from './branches.schemas';

export const branchesRouter = Router();

// Public: needed by the customer registration form before the user has an account.
// Must be registered before '/:id' so "public" is not parsed as an id.
branchesRouter.get('/public', controller.listPublic);

branchesRouter.use(authenticate);

const office = requireRole(Role.SUPER_ADMIN, Role.BRANCH_ADMIN);
const superAdmin = requireRole(Role.SUPER_ADMIN);

branchesRouter.get('/', office, validate({ query: listBranchesQuery }), controller.list);
branchesRouter.get('/:id', office, validate({ params: idParams }), controller.getById);
branchesRouter.post('/', superAdmin, validate({ body: createBranchBody }), controller.create);
branchesRouter.patch('/:id', superAdmin, validate({ params: idParams, body: updateBranchBody }), controller.update);

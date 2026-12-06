import { Router } from 'express';
import { Role } from '@prisma/client';
import { authenticate } from '../../middleware/authenticate';
import { requireRole } from '../../middleware/authorize';
import { validate } from '../../middleware/validate';
import * as controller from './installations.controller';
import { assignJobBody, cancelJobBody, createJobBody, engineerUpdateBody, jobParams, listJobsQuery } from './installations.schemas';

const office = requireRole(Role.SUPER_ADMIN, Role.BRANCH_ADMIN);
const engineer = requireRole(Role.FIELD_ENGINEER);
// Every role can read; what each one sees is decided by jobScope() in the service.
const anyRole = requireRole(Role.SUPER_ADMIN, Role.BRANCH_ADMIN, Role.FIELD_ENGINEER, Role.CUSTOMER);

export const installationJobsRouter = Router();
installationJobsRouter.use(authenticate);

installationJobsRouter.get('/', anyRole, validate({ query: listJobsQuery }), controller.list);
installationJobsRouter.post('/', office, validate({ body: createJobBody }), controller.create);
installationJobsRouter.get('/:id', anyRole, validate({ params: jobParams }), controller.getById);
installationJobsRouter.post('/:id/assign', office, validate({ params: jobParams, body: assignJobBody }), controller.assign);
installationJobsRouter.post('/:id/cancel', office, validate({ params: jobParams, body: cancelJobBody }), controller.cancel);
installationJobsRouter.post('/:id/updates', engineer, validate({ params: jobParams, body: engineerUpdateBody }), controller.engineerUpdate);

import { Router } from 'express';
import { Role } from '@prisma/client';
import { authenticate } from '../../middleware/authenticate';
import { requireRole } from '../../middleware/authorize';
import { validate } from '../../middleware/validate';
import * as controller from './billing.controller';
import { idParams, listInvoicesQuery, listPaymentsQuery } from './billing.schemas';

const office = requireRole(Role.SUPER_ADMIN, Role.BRANCH_ADMIN);
const officeOrCustomer = requireRole(Role.SUPER_ADMIN, Role.BRANCH_ADMIN, Role.CUSTOMER);

export const invoicesRouter = Router();
invoicesRouter.use(authenticate, officeOrCustomer);
invoicesRouter.get('/', validate({ query: listInvoicesQuery }), controller.listInvoices);
invoicesRouter.get('/:id', validate({ params: idParams }), controller.getInvoice);
invoicesRouter.post('/:id/payments', validate({ params: idParams }), controller.checkout);

export const paymentsRouter = Router();
paymentsRouter.use(authenticate);
// The full payments list (incl. refund review queue) is an office tool.
paymentsRouter.get('/', office, validate({ query: listPaymentsQuery }), controller.listPayments);
paymentsRouter.get('/:id', officeOrCustomer, validate({ params: idParams }), controller.getPayment);

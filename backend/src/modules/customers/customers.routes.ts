import { Router } from 'express';
import { Role } from '@prisma/client';
import { authenticate } from '../../middleware/authenticate';
import { requireRole } from '../../middleware/authorize';
import { validate } from '../../middleware/validate';
import * as controller from './customers.controller';
import {
  addressParams,
  createAddressBody,
  createCustomerBody,
  customerParams,
  listAddressesQuery,
  listCustomersQuery,
  updateAddressBody,
  updateCustomerBody,
} from './customers.schemas';

export const customersRouter = Router();

const office = requireRole(Role.SUPER_ADMIN, Role.BRANCH_ADMIN);
// Customers may use the per-customer routes; the service then limits them to their own record.
const officeOrCustomer = requireRole(Role.SUPER_ADMIN, Role.BRANCH_ADMIN, Role.CUSTOMER);

customersRouter.use(authenticate);

customersRouter.post('/', office, validate({ body: createCustomerBody }), controller.create);
customersRouter.get('/', office, validate({ query: listCustomersQuery }), controller.list);
customersRouter.get('/:customerId', officeOrCustomer, validate({ params: customerParams }), controller.getById);
customersRouter.patch('/:customerId', officeOrCustomer, validate({ params: customerParams, body: updateCustomerBody }), controller.update);

customersRouter.get(
  '/:customerId/addresses',
  officeOrCustomer,
  validate({ params: customerParams, query: listAddressesQuery }),
  controller.listAddresses,
);
customersRouter.post(
  '/:customerId/addresses',
  officeOrCustomer,
  validate({ params: customerParams, body: createAddressBody }),
  controller.createAddress,
);
customersRouter.get('/:customerId/addresses/:addressId', officeOrCustomer, validate({ params: addressParams }), controller.getAddress);
customersRouter.patch(
  '/:customerId/addresses/:addressId',
  officeOrCustomer,
  validate({ params: addressParams, body: updateAddressBody }),
  controller.updateAddress,
);
customersRouter.delete('/:customerId/addresses/:addressId', officeOrCustomer, validate({ params: addressParams }), controller.removeAddress);

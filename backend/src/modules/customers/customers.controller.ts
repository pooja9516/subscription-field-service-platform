import type { Request, Response } from 'express';
import { contextFrom } from '../../lib/context';
import { sendData, validatedQuery } from '../../lib/http';
import * as customersService from './customers.service';
import * as addressesService from './addresses.service';
import type {
  CreateAddressInput,
  CreateCustomerInput,
  ListCustomersQuery,
  UpdateAddressInput,
  UpdateCustomerInput,
} from './customers.schemas';

const customerId = (req: Request) => req.params.customerId as string;
const addressId = (req: Request) => req.params.addressId as string;

export async function create(req: Request, res: Response): Promise<void> {
  sendData(res, await customersService.createCustomer(contextFrom(req), req.body as CreateCustomerInput), 201);
}

export async function list(req: Request, res: Response): Promise<void> {
  const query = validatedQuery<ListCustomersQuery>(req);
  const { items, total } = await customersService.listCustomers(contextFrom(req), query);
  sendData(res, items, 200, { page: query.page, pageSize: query.pageSize, total });
}

export async function getById(req: Request, res: Response): Promise<void> {
  sendData(res, await customersService.getCustomer(contextFrom(req), customerId(req)));
}

export async function update(req: Request, res: Response): Promise<void> {
  sendData(res, await customersService.updateCustomer(contextFrom(req), customerId(req), req.body as UpdateCustomerInput));
}

export async function listAddresses(req: Request, res: Response): Promise<void> {
  const { includeArchived } = validatedQuery<{ includeArchived: boolean }>(req);
  sendData(res, await addressesService.listAddresses(contextFrom(req), customerId(req), includeArchived));
}

export async function getAddress(req: Request, res: Response): Promise<void> {
  sendData(res, await addressesService.getAddress(contextFrom(req), customerId(req), addressId(req)));
}

export async function createAddress(req: Request, res: Response): Promise<void> {
  const address = await addressesService.createAddress(contextFrom(req), customerId(req), req.body as CreateAddressInput);
  sendData(res, address, 201);
}

export async function updateAddress(req: Request, res: Response): Promise<void> {
  const address = await addressesService.updateAddress(
    contextFrom(req), customerId(req), addressId(req), req.body as UpdateAddressInput,
  );
  sendData(res, address);
}

export async function removeAddress(req: Request, res: Response): Promise<void> {
  sendData(res, await addressesService.removeAddress(contextFrom(req), customerId(req), addressId(req)));
}

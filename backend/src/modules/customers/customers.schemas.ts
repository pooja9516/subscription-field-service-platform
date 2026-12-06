import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { paginationQuery } from '../../lib/pagination';
import { emailField, fullNameField, phoneField } from '../users/users.schemas';

export const customerParams = z.object({ customerId: z.uuid() });

/** Office-created customer (no login; the customer may register separately). */
export const createCustomerBody = z.object({
  fullName: fullNameField,
  email: emailField.optional(),
  phone: phoneField.optional(),
  branchId: z.uuid().optional(), // required for super admin; branch admins default to own branch
});
export type CreateCustomerInput = z.infer<typeof createCustomerBody>;

/** `.strict()`: sending e.g. `branchId` or `userId` is an explicit 400, not silently ignored. */
export const updateCustomerBody = z
  .object({
    fullName: fullNameField.optional(),
    email: emailField.nullable().optional(),
    phone: phoneField.nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'at least one field must be provided');
export type UpdateCustomerInput = z.infer<typeof updateCustomerBody>;

export const listCustomersQuery = paginationQuery.extend({
  branchId: z.uuid().optional(),
  search: z.string().trim().min(1).max(100).optional(),
});
export type ListCustomersQuery = z.infer<typeof listCustomersQuery>;

export const customerSelect = {
  id: true,
  branchId: true,
  userId: true,
  fullName: true,
  email: true,
  phone: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.CustomerSelect;

export type CustomerDto = Prisma.CustomerGetPayload<{ select: typeof customerSelect }>;

export const addressParams = z.object({ customerId: z.uuid(), addressId: z.uuid() });

const label = z.string().trim().min(1).max(50);
const line = z.string().trim().min(1).max(200);
const place = z.string().trim().min(2).max(100);
const postalCode = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9 -]{2,11}$/, 'must be a valid postal code');
const country = z.string().trim().toUpperCase().pipe(z.string().regex(/^[A-Z]{2}$/, 'must be a 2-letter ISO country code'));

export const createAddressBody = z.object({
  label: label.optional(),
  line1: line,
  line2: line.optional(),
  city: place,
  state: place,
  postalCode,
  country: country.default('IN'),
});
export type CreateAddressInput = z.infer<typeof createAddressBody>;

export const updateAddressBody = z
  .object({
    label: label.nullable().optional(),
    line1: line.optional(),
    line2: line.nullable().optional(),
    city: place.optional(),
    state: place.optional(),
    postalCode: postalCode.optional(),
    country: country.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'at least one field must be provided');
export type UpdateAddressInput = z.infer<typeof updateAddressBody>;

/** Fields that describe the physical location (immutable once used by a subscription). */
export const LOCATION_FIELDS = ['line1', 'line2', 'city', 'state', 'postalCode', 'country'] as const;

export const listAddressesQuery = z.object({
  includeArchived: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .default(false),
});

export const addressSelect = {
  id: true,
  customerId: true,
  label: true,
  line1: true,
  line2: true,
  city: true,
  state: true,
  postalCode: true,
  country: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.AddressSelect;

export type AddressDto = Prisma.AddressGetPayload<{ select: typeof addressSelect }>;

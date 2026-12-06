import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { paginationQuery } from '../../lib/pagination';

const code = z
  .string()
  .trim()
  .toUpperCase()
  .pipe(z.string().regex(/^[A-Z0-9-]{2,30}$/, 'must be 2-30 characters: letters, digits or "-"'));
const name = z.string().trim().min(2).max(120);
const booleanQuery = z.enum(['true', 'false']).transform((v) => v === 'true');

/** Amount in minor units (paise). Upper bound keeps it inside a PostgreSQL INTEGER. */
const priceMinor = z.number().int('must be a whole number of paise').min(0).max(2_000_000_000);
/** Assumption A4: single currency. Enforced here so the assumption is a real rule. */
const currency = z.literal('INR', { error: 'only INR is supported' });

export const idParams = z.object({ id: z.uuid() });

export const createServiceBody = z.object({
  code,
  name,
  description: z.string().trim().max(2000).optional(),
});
export type CreateServiceInput = z.infer<typeof createServiceBody>;

export const updateServiceBody = z
  .object({
    name: name.optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict() // `code` is immutable
  .refine((v) => Object.keys(v).length > 0, 'at least one field must be provided');
export type UpdateServiceInput = z.infer<typeof updateServiceBody>;

export const listServicesQuery = paginationQuery.extend({
  isActive: booleanQuery.optional(),
  search: z.string().trim().min(1).max(100).optional(),
});
export type ListServicesQuery = z.infer<typeof listServicesQuery>;

export const serviceSelect = {
  id: true,
  code: true,
  name: true,
  description: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.ServiceSelect;

export const createPlanBody = z.object({
  serviceId: z.uuid(),
  code,
  name,
  priceMinor,
  currency: currency.default('INR'),
  durationMonths: z.number().int().min(1).max(60),
  terms: z.string().trim().min(10).max(10_000),
});
export type CreatePlanInput = z.infer<typeof createPlanBody>;

export const updatePlanBody = z
  .object({
    name: name.optional(),
    priceMinor: priceMinor.optional(),
    durationMonths: z.number().int().min(1).max(60).optional(),
    terms: z.string().trim().min(10).max(10_000).optional(),
    isActive: z.boolean().optional(),
  })
  .strict() // `code`, `serviceId` and `currency` are immutable
  .refine((v) => Object.keys(v).length > 0, 'at least one field must be provided');
export type UpdatePlanInput = z.infer<typeof updatePlanBody>;

export const listPlansQuery = paginationQuery.extend({
  serviceId: z.uuid().optional(),
  isActive: booleanQuery.optional(),
});
export type ListPlansQuery = z.infer<typeof listPlansQuery>;

export const planSelect = {
  id: true,
  serviceId: true,
  code: true,
  name: true,
  priceMinor: true,
  currency: true,
  durationMonths: true,
  terms: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
  service: { select: { id: true, code: true, name: true, isActive: true } },
} satisfies Prisma.PlanSelect;

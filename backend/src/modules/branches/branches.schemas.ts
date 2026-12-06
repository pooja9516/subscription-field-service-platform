import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { paginationQuery } from '../../lib/pagination';

/** Branch codes are short, upper-case identifiers, e.g. "BLR-01". */
const branchCode = z
  .string()
  .trim()
  .toUpperCase()
  .pipe(z.string().regex(/^[A-Z0-9-]{2,20}$/, 'must be 2-20 characters: letters, digits or "-"'));

const branchName = z.string().trim().min(2).max(120);

export const createBranchBody = z.object({
  code: branchCode,
  name: branchName,
});
export type CreateBranchInput = z.infer<typeof createBranchBody>;

/** `code` is intentionally not updatable: it is a stable business identifier. */
export const updateBranchBody = z
  .object({
    name: branchName.optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'at least one field must be provided');
export type UpdateBranchInput = z.infer<typeof updateBranchBody>;

export const listBranchesQuery = paginationQuery.extend({
  isActive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  search: z.string().trim().min(1).max(100).optional(),
});
export type ListBranchesQuery = z.infer<typeof listBranchesQuery>;

export const branchSelect = {
  id: true,
  code: true,
  name: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.BranchSelect;

export type BranchDto = Prisma.BranchGetPayload<{ select: typeof branchSelect }>;

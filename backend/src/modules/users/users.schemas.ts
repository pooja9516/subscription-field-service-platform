import { z } from 'zod';
import { Prisma, Role } from '@prisma/client';
import { paginationQuery } from '../../lib/pagination';

/** Trimmed and lower-cased before validation (DB CHECK requires lower-case). */
export const emailField = z.string().trim().toLowerCase().pipe(z.email('must be a valid email address').max(254));

/**
 * bcrypt only uses the first 72 *bytes*, so longer passwords are rejected
 * rather than silently truncated.
 */
export const passwordField = z
  .string()
  .min(8, 'must be at least 8 characters')
  .refine((v) => Buffer.byteLength(v, 'utf8') <= 72, 'must be at most 72 bytes')
  .refine((v) => /[A-Za-z]/.test(v) && /\d/.test(v), 'must contain at least one letter and one number');

export const fullNameField = z.string().trim().min(2).max(120);
export const phoneField = z
  .string()
  .trim()
  .regex(/^\+?[0-9][0-9\s-]{6,18}$/, 'must be a valid phone number');

export const idParams = z.object({ id: z.uuid() });

/** Staff roles that can be created through /users (customers register via /auth/register). */
export const staffRole = z.enum([Role.SUPER_ADMIN, Role.BRANCH_ADMIN, Role.FIELD_ENGINEER]);

export const createUserBody = z.object({
  email: emailField,
  password: passwordField,
  fullName: fullNameField,
  phone: phoneField.optional(),
  role: staffRole,
  branchId: z.uuid().optional(),
});
export type CreateUserInput = z.infer<typeof createUserBody>;

export const updateUserBody = z
  .object({
    fullName: fullNameField.optional(),
    phone: phoneField.nullable().optional(),
    isActive: z.boolean().optional(),
    branchId: z.uuid().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'at least one field must be provided');
export type UpdateUserInput = z.infer<typeof updateUserBody>;

export const listUsersQuery = paginationQuery.extend({
  role: z.enum(Role).optional(),
  branchId: z.uuid().optional(),
  isActive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  search: z.string().trim().min(1).max(100).optional(),
});
export type ListUsersQuery = z.infer<typeof listUsersQuery>;

/** The only user fields ever returned by the API: never the password hash. */
export const publicUserSelect = {
  id: true,
  email: true,
  fullName: true,
  phone: true,
  role: true,
  branchId: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.UserSelect;

export type PublicUser = Prisma.UserGetPayload<{ select: typeof publicUserSelect }>;

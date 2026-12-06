import { z } from 'zod';
import { emailField, fullNameField, passwordField, phoneField } from '../users/users.schemas';

/**
 * Customer self-registration. Note there is no `role` field: anything extra in
 * the body (e.g. `"role": "SUPER_ADMIN"`) is stripped by validation, so a
 * registration can only ever create a CUSTOMER (mass-assignment protection).
 */
export const registerBody = z.object({
  email: emailField,
  password: passwordField,
  fullName: fullNameField,
  phone: phoneField.optional(),
  branchId: z.uuid(),
});
export type RegisterInput = z.infer<typeof registerBody>;

/** Login does not apply the password policy: old passwords must still work. */
export const loginBody = z.object({
  email: emailField,
  password: z.string().min(1).max(200),
});
export type LoginInput = z.infer<typeof loginBody>;

export const changePasswordBody = z
  .object({
    currentPassword: z.string().min(1).max(200),
    newPassword: passwordField,
  })
  .refine((v) => v.currentPassword !== v.newPassword, {
    path: ['newPassword'],
    message: 'must be different from the current password',
  });
export type ChangePasswordInput = z.infer<typeof changePasswordBody>;

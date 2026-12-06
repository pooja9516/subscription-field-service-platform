import bcrypt from 'bcryptjs';
import { env } from '../config/env';

/**
 * bcrypt: slow, salted, adaptive hash designed for passwords.
 * Note: bcrypt only uses the first 72 bytes; request validation caps password length.
 */
export function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, env.BCRYPT_ROUNDS);
}

export function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

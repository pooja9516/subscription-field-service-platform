import jwt from 'jsonwebtoken';
import { signAccessToken, verifyAccessToken } from '../../src/lib/jwt';
import { hashPassword, verifyPassword } from '../../src/lib/password';
import { UnauthenticatedError } from '../../src/lib/errors';
import { env } from '../../src/config/env';

const userId = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';

describe('access tokens', () => {
  it('round-trips subject and role', () => {
    const token = signAccessToken({ sub: userId, role: 'BRANCH_ADMIN' });
    expect(verifyAccessToken(token)).toEqual({ sub: userId, role: 'BRANCH_ADMIN' });
  });

  it('rejects a token with a tampered payload', () => {
    const [h, , s] = signAccessToken({ sub: userId, role: 'CUSTOMER' }).split('.');
    const forgedPayload = Buffer.from(JSON.stringify({ sub: userId, role: 'SUPER_ADMIN' })).toString('base64url');
    expect(() => verifyAccessToken(`${h}.${forgedPayload}.${s}`)).toThrow(UnauthenticatedError);
  });

  it('rejects a token signed with another secret', () => {
    const token = jwt.sign({ role: 'CUSTOMER' }, 'another-secret-another-secret-another', {
      subject: userId, issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE,
    });
    expect(() => verifyAccessToken(token)).toThrow(UnauthenticatedError);
  });

  it('rejects an unsigned "alg: none" token', () => {
    const token = jwt.sign({ role: 'SUPER_ADMIN', sub: userId, iss: env.JWT_ISSUER, aud: env.JWT_AUDIENCE }, '', { algorithm: 'none' });
    expect(() => verifyAccessToken(token)).toThrow(UnauthenticatedError);
  });

  it('rejects an expired token', () => {
    const token = jwt.sign({ role: 'CUSTOMER', exp: Math.floor(Date.now() / 1000) - 10 }, env.JWT_SECRET, {
      subject: userId, issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE,
    });
    expect(() => verifyAccessToken(token)).toThrow('Invalid or expired token');
  });

  it('rejects a token for the wrong audience', () => {
    const token = jwt.sign({ role: 'CUSTOMER' }, env.JWT_SECRET, {
      subject: userId, issuer: env.JWT_ISSUER, audience: 'some-other-app',
    });
    expect(() => verifyAccessToken(token)).toThrow(UnauthenticatedError);
  });

  it('rejects a validly signed token with an unknown role', () => {
    const token = jwt.sign({ role: 'GOD_MODE' }, env.JWT_SECRET, {
      subject: userId, issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE,
    });
    expect(() => verifyAccessToken(token)).toThrow(UnauthenticatedError);
  });
});

describe('password hashing', () => {
  it('produces a salted bcrypt hash that verifies only the right password', async () => {
    const hash = await hashPassword('Correct horse 1!');
    expect(hash).toMatch(/^\$2[aby]\$/);
    expect(hash).not.toContain('Correct horse');
    expect(await hashPassword('Correct horse 1!')).not.toBe(hash); // different salt each time
    expect(await verifyPassword('Correct horse 1!', hash)).toBe(true);
    expect(await verifyPassword('wrong password', hash)).toBe(false);
  });
});

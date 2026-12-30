import { generateKeyPairSync } from 'node:crypto';

import { MANAGED_DEVICE_JWT_PURPOSE } from '@lobechat/types';
import { SignJWT } from 'jose';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { validateManagedDeviceJWT } from './internalJwt';

const authEnv = vi.hoisted(() => ({ JWKS_KEY: '' }));
vi.mock('@/envs/auth', () => ({ authEnv }));

describe('managed device bearer verification', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const claims = {
    device_id: 'fixture-device',
    exp: Math.floor(Date.now() / 1000) + 60,
    purpose: MANAGED_DEVICE_JWT_PURPOSE,
    sub: 'fixture-principal',
  };
  beforeAll(() => {
    // Verification needs only the trusted RSA public key, not a private key.
    authEnv.JWKS_KEY = JSON.stringify({
      keys: [{ ...publicKey.export({ format: 'jwk' }), alg: 'RS256', kid: 'fixture' }],
    });
  });
  const signed = (overrides: Record<string, unknown>, alg = 'RS256', key = privateKey) =>
    new SignJWT({ ...claims, ...overrides }).setProtectedHeader({ alg, kid: 'fixture' }).sign(key);

  it.each([
    { exp: undefined },
    { exp: 1 },
    { purpose: 'workspace-device-connect' },
    { sub: '' },
    { device_id: undefined },
    { device_id: 123 },
    { workspace_id: 'different-principal' },
    { workspace_id: null },
  ])('rejects invalid or missing claims: %j', async (overrides) => {
    expect(await validateManagedDeviceJWT(await signed(overrides))).toBeNull();
  });
  it('accepts the existing RS256 format and rejects another key or algorithm', async () => {
    expect(await validateManagedDeviceJWT(await signed({}))).toMatchObject({
      deviceId: claims.device_id,
      sub: claims.sub,
      workspaceId: undefined,
    });
    expect(
      await validateManagedDeviceJWT(await signed({ workspace_id: claims.sub })),
    ).toMatchObject({ sub: claims.sub, workspaceId: claims.sub });
    const untrusted = generateKeyPairSync('rsa', { modulusLength: 2048 });
    expect(
      await validateManagedDeviceJWT(await signed({}, 'RS256', untrusted.privateKey)),
    ).toBeNull();
    expect(await validateManagedDeviceJWT(await signed({}, 'PS256'))).toBeNull();
  });
});

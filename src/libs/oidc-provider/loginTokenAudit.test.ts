/**
 * The audit only watches: every token here must keep the outcome it had before,
 * and the ones a stricter check would refuse must be counted.
 */
import { generateKeyPairSync } from 'node:crypto';

import { SignJWT } from 'jose';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { validateOIDCJWT as ValidateOIDCJWT } from './jwt';

const mocks = vi.hoisted(() => ({
  authEnv: {
    INTERNAL_JWT_EXPIRATION: '30s',
    JWKS_KEY: '',
    OIDC_ISSUER_ORIGIN: 'https://id.example.com',
  },
  recordLoginToken: vi.fn(),
}));

vi.mock('@/envs/auth', () => ({ authEnv: mocks.authEnv }));
vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'https://app.example.com' } }));
vi.mock('@/business/server/oidcResources', () => ({
  businessResourceServers: () => ({
    'https://app.example.com/mcp': {
      audience: 'https://app.example.com/mcp',
      paths: ['/mcp'],
      scope: 'mcp',
    },
  }),
}));
vi.mock('@lobechat/observability-otel/modules/login-token', () => ({
  recordLoginToken: mocks.recordLoginToken,
}));

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });

const ISSUER = 'https://id.example.com/oidc';
const LEGACY_ISSUER = 'https://app.example.com/oidc';
const API = 'urn:lobehub:chat';

const sign = (claims: Record<string, unknown>) =>
  new SignJWT({ client_id: 'lobehub-desktop', sub: 'user-secret-id', ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(privateKey);

let warn: ReturnType<typeof vi.spyOn>;
let validateOIDCJWT: typeof ValidateOIDCJWT;

beforeAll(() => {
  mocks.authEnv.JWKS_KEY = JSON.stringify({
    keys: [{ ...privateKey.export({ format: 'jwk' }), alg: 'RS256', kid: 'test-key', use: 'sig' }],
  });
});

beforeEach(async () => {
  vi.resetModules();
  mocks.recordLoginToken.mockReset();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  ({ validateOIDCJWT } = await import('./jwt'));
});

afterEach(() => {
  vi.useRealTimers();
  warn.mockRestore();
});

describe('login token audit', () => {
  it.each([
    ['the current issuer', { aud: API, iss: ISSUER }, undefined],
    ['the issuer before the move', { aud: [API], iss: LEGACY_ISSUER }, undefined],
    [
      'a business resource',
      { aud: 'https://app.example.com/mcp', iss: ISSUER },
      { pathname: '/mcp' },
    ],
  ])('passes an access token from %s', async (_, claims, options) => {
    await expect(validateOIDCJWT(await sign(claims), options)).resolves.toMatchObject({
      userId: 'user-secret-id',
    });

    expect(mocks.recordLoginToken).toHaveBeenCalledExactlyOnceWith({
      kind: 'access',
      surface: 'unknown',
      verdict: 'pass',
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('passes the tokens the server signs for sandboxes and device runs', async () => {
    const { signHeteroOperationJWT, signUserJWT } = await import('@/libs/trpc/utils/internalJwt');

    await validateOIDCJWT(await signUserJWT('user-1'), { surface: 'trpc' });
    await validateOIDCJWT(
      await signHeteroOperationJWT({
        capabilities: ['hetero:ingest'],
        operationId: 'operation-1',
        userId: 'user-1',
      }),
      { surface: 'webapi' },
    );

    expect(mocks.recordLoginToken.mock.calls.map(([metric]) => metric)).toEqual([
      { kind: 'cli_sandbox', surface: 'trpc', verdict: 'pass' },
      { kind: 'hetero_operation', surface: 'webapi', verdict: 'pass' },
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['no issuer', { aud: API }, 'access', 'issuer_missing'],
    ['another issuer', { aud: API, iss: 'https://x.test' }, 'access', 'issuer_unexpected'],
    ['no audience', { iss: ISSUER }, 'access', 'audience_missing'],
    ['another audience', { aud: 'urn:x', iss: ISSUER }, 'access', 'audience_unexpected'],
    ['one foreign audience', { aud: [API, 'urn:x'], iss: ISSUER }, 'access', 'audience_unexpected'],
    [
      'an unlisted purpose',
      { aud: API, iss: ISSUER, purpose: 'other' },
      'unknown',
      'purpose_unknown',
    ],
    [
      'an operation purpose without its issuer',
      { aud: 'urn:lobehub:hetero-operation', purpose: 'hetero-operation' },
      'hetero_operation',
      'issuer_missing',
    ],
  ])('still accepts a token with %s, and counts it', async (_, claims, kind, verdict) => {
    const token = await sign(claims);

    await expect(validateOIDCJWT(token, { surface: 'openapi' })).resolves.toMatchObject({
      userId: 'user-secret-id',
    });

    expect(mocks.recordLoginToken).toHaveBeenCalledExactlyOnceWith({
      kind,
      surface: 'openapi',
      verdict,
    });
    expect(warn).toHaveBeenCalledOnce();
    const line = warn.mock.calls[0].join(' ');
    expect(line).toContain('[login-token-audit]');
    expect(line).toContain(verdict);
    expect(line).not.toContain('\n');
    expect(line).not.toContain('user-secret-id');
    expect(line).not.toContain(token);
  });

  it('logs a repeated finding once per window but counts every one', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const use = async () => validateOIDCJWT(await sign({ aud: API }));

    await use();
    await use();
    expect(warn).toHaveBeenCalledOnce();
    expect(mocks.recordLoginToken).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(10 * 60_000);
    await use();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('does not count a token that is already refused', async () => {
    const { signTunnelAccessToken } = await import('@/libs/trpc/utils/internalJwt');

    await expect(
      validateOIDCJWT(await signTunnelAccessToken({ userId: 'user-1' })),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(mocks.recordLoginToken).not.toHaveBeenCalled();
  });

  it('never fails a login when the audit itself fails', async () => {
    mocks.recordLoginToken.mockImplementation(() => {
      throw new Error('otel unavailable');
    });

    await expect(validateOIDCJWT(await sign({ aud: API, iss: ISSUER }))).resolves.toMatchObject({
      userId: 'user-secret-id',
    });
  });
});

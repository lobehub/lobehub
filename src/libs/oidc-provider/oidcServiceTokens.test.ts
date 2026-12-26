// @vitest-environment node
import { generateKeyPairSync } from 'node:crypto';

import { decodeProtectedHeader, importJWK, SignJWT } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { authEnv, service } = vi.hoisted(() => ({
  authEnv: {} as Record<string, unknown>,
  service: {
    getInternalKeys: vi.fn(),
    getLoginKeys: vi.fn(),
    issueToken: vi.fn(),
    reportTokenUsage: vi.fn(),
  },
}));
vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'https://app.example.com' } }));
vi.mock('@/envs/auth', () => ({ authEnv }));
vi.mock('./service', () => ({
  oidcServiceClient: () => (authEnv.OIDC_SERVICE_URL ? service : undefined),
}));

const createKey = (kid: string) => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const common = { alg: 'RS256', kid, use: 'sig' };
  return {
    jwk: { ...privateKey.export({ format: 'jwk' }), ...common },
    jwks: JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), ...common }] }),
    kid,
  };
};
const mainKey = createKey('main');
const internalKey = createKey('internal');
const loginKey = createKey('login');

const LOGIN_ISSUER = 'https://id.test';
const INTERNAL_ISSUER = 'urn:lobehub:internal';

const now = () => Math.floor(Date.now() / 1000);

const sign = async (key: typeof mainKey, claims: Record<string, unknown>) =>
  new SignJWT({ exp: now() + 60, iat: now(), sub: 'user-1', ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: key.kid })
    .sign(await importJWK(key.jwk, 'RS256'));

const load = async () => ({
  ...(await import('@/libs/trpc/utils/internalJwt')),
  ...(await import('./jwt')),
});

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.useFakeTimers({ now: new Date('2026-12-24T00:00:00Z') });
  service.issueToken.mockImplementation(async ({ ttl, type }) => ({
    token: await sign(internalKey, {
      exp: now() + Number(ttl.seconds),
      iss: INTERNAL_ISSUER,
      purpose: type,
    }),
  }));
  service.getInternalKeys.mockResolvedValue({ jwks: internalKey.jwks });
  service.getLoginKeys.mockResolvedValue({
    issuers: [{ issuer: LOGIN_ISSUER, jwks: loginKey.jwks }],
  });
  service.reportTokenUsage.mockResolvedValue({});
  Object.assign(authEnv, {
    INTERNAL_JWT_EXPIRATION: '30s',
    JWKS_KEY: JSON.stringify({ keys: [mainKey.jwk] }),
    OIDC_SERVICE_URL: 'http://oidc.test',
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('issuing a token', () => {
  it('asks the service for every type', async () => {
    const { signTunnelAccessToken, signUserJWT } = await load();

    expect(decodeProtectedHeader(await signUserJWT('user-1', '4h')).kid).toBe('internal');
    expect(service.issueToken).toHaveBeenCalledExactlyOnceWith({
      claims: {},
      subject: 'user-1',
      ttl: { nanos: 0, seconds: 14_400n },
      type: 'cli-sandbox',
    });
    expect(decodeProtectedHeader(await signTunnelAccessToken({ userId: 'user-1' })).kid).toBe(
      'internal',
    );
  });

  it('signs everything here without the service', async () => {
    authEnv.OIDC_SERVICE_URL = undefined;
    const { signUserJWT } = await load();

    expect(decodeProtectedHeader(await signUserJWT('user-1')).kid).toBe('main');
    expect(service.issueToken).not.toHaveBeenCalled();
  });

  it('fails when the service does, instead of using the key of this server', async () => {
    service.issueToken.mockRejectedValue(new Error('unavailable'));
    const { signUserJWT } = await load();

    await expect(signUserJWT('user-1')).rejects.toThrow('unavailable');
  });

  it('leaves out the claims that are not set', async () => {
    const { signHeteroOperationJWT } = await load();
    await signHeteroOperationJWT({
      capabilities: ['hetero:ingest'],
      operationId: 'op-1',
      userId: 'user-1',
      workspaceId: '',
    });

    expect(service.issueToken.mock.lastCall![0].claims).toEqual({
      capabilities: ['hetero:ingest'],
      operation_id: 'op-1',
    });
  });

  it('asks for a type that only the deployment has, which signs it without the service', async () => {
    const { issueByOidcService } = await import('./issueToken');
    const request = {
      claims: { device_id: 'device-1', workspace_id: undefined },
      expires: new Date(Date.now() + 90_000),
      subject: 'user-1',
    };

    expect(decodeProtectedHeader((await issueByOidcService('plan-run', request))!).kid).toBe(
      'internal',
    );
    expect(service.issueToken).toHaveBeenCalledExactlyOnceWith({
      claims: { device_id: 'device-1' },
      subject: 'user-1',
      ttl: { nanos: 0, seconds: 90n },
      type: 'plan-run',
    });
    authEnv.OIDC_SERVICE_URL = undefined;
    expect(await issueByOidcService('plan-run', request)).toBeUndefined();
  });

  it.each([
    ['15s', 15n],
    ['1m', 60n],
    ['2 hours', 7200n],
    ['1.5 h', 5400n],
    ['1 day', 86_400n],
    // The service refuses to issue a longer one.
    ['30d', 86_400n],
  ])('understands a lifetime of %s', async (expiration, seconds) => {
    authEnv.INTERNAL_JWT_EXPIRATION = expiration;
    const { signInternalJWT } = await load();
    await signInternalJWT();

    expect(service.issueToken.mock.lastCall![0].ttl).toEqual({ nanos: 0, seconds });
  });

  it('uses a token for internal calls again during the first half of its lifetime', async () => {
    const { signInternalJWT } = await load();
    const first = await signInternalJWT();
    vi.advanceTimersByTime(14_000);
    expect(await signInternalJWT()).toBe(first);
    vi.advanceTimersByTime(2000);
    expect(await signInternalJWT()).not.toBe(first);
    expect(service.issueToken).toHaveBeenCalledTimes(2);
  });
});

describe('accepting a token of the service', () => {
  it('takes a login of the issuer that owns the key', async () => {
    const { validateOIDCJWT } = await load();
    const token = await sign(loginKey, { iss: LOGIN_ISSUER });

    await expect(validateOIDCJWT(token)).resolves.toMatchObject({ userId: 'user-1' });
  });

  it.each([
    ['a login of another issuer', loginKey, { iss: 'https://other.test' }],
    ['a login that claims to be internal', loginKey, { iss: INTERNAL_ISSUER, purpose: 'x' }],
    ['a login with a purpose', loginKey, { iss: LOGIN_ISSUER, purpose: 'cli-sandbox' }],
    ['an internal token that claims to be a login', internalKey, { iss: LOGIN_ISSUER }],
    ['an internal token without a purpose', internalKey, { iss: INTERNAL_ISSUER }],
  ])('refuses %s', async (_, key, claims) => {
    const { validateOIDCJWT } = await load();

    await expect(validateOIDCJWT(await sign(key, claims))).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
  });

  it('checks internal tokens with the keys of the service', async () => {
    const { signInternalJWT, validateInternalJWT } = await load();

    expect(await validateInternalJWT(await signInternalJWT())).toBe(true);
  });

  it('does not ask for a token that its own key has signed', async () => {
    const { validateOIDCJWT } = await load();
    await validateOIDCJWT(await sign(mainKey, {}));

    expect(service.getLoginKeys).not.toHaveBeenCalled();
  });

  it('asks once for keys, whoever sends unknown ones', async () => {
    const { validateOIDCJWT } = await load();
    const unknown = await sign(createKey('unknown'), {});
    await Promise.allSettled([validateOIDCJWT(unknown), validateOIDCJWT(unknown)]);
    await expect(validateOIDCJWT(unknown)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(service.getLoginKeys).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(16_000);
    await validateOIDCJWT(unknown).catch(() => {});
    expect(service.getLoginKeys).toHaveBeenCalledTimes(2);
  });

  it('does not let an unknown key hold up tokens with known ones', async () => {
    const { validateOIDCJWT } = await load();
    const login = await sign(loginKey, { iss: LOGIN_ISSUER });
    await validateOIDCJWT(login);

    vi.advanceTimersByTime(16_000);
    let answer: (value: unknown) => void = () => {};
    service.getLoginKeys.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const unknown = validateOIDCJWT(await sign(createKey('unknown'), {})).catch(() => 'refused');
    await expect(validateOIDCJWT(login)).resolves.toBeDefined();
    answer({ issuers: [] });
    await expect(unknown).resolves.toBe('refused');
  }, 5000);

  it('does not call a token invalid when the keys cannot be fetched', async () => {
    const { validateInternalJWT, validateOIDCJWT } = await load();
    const login = await sign(loginKey, { iss: LOGIN_ISSUER });
    const internal = await sign(internalKey, {
      iss: INTERNAL_ISSUER,
      purpose: 'lobe-internal-call',
    });
    service.getLoginKeys.mockRejectedValue(new Error('unavailable'));

    // The second time without asking, because it has just failed.
    for (let round = 0; round < 2; round++) {
      await expect(validateOIDCJWT(login)).rejects.toMatchObject({
        name: 'TokenKeysUnavailableError',
      });
      await expect(validateInternalJWT(internal)).rejects.toMatchObject({
        name: 'TokenKeysUnavailableError',
      });
    }
    expect(service.getLoginKeys).toHaveBeenCalledTimes(1);

    service.getLoginKeys.mockResolvedValue({
      issuers: [{ issuer: LOGIN_ISSUER, jwks: loginKey.jwks }],
    });
    vi.advanceTimersByTime(16_000);
    await expect(validateOIDCJWT(login)).resolves.toMatchObject({ userId: 'user-1' });
  });

  it('keeps known keys while the service does not answer, and drops them once withdrawn', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { validateOIDCJWT } = await load();
    const login = () => sign(loginKey, { iss: LOGIN_ISSUER });
    await validateOIDCJWT(await login());

    service.getLoginKeys.mockRejectedValue(new Error('unavailable'));
    vi.advanceTimersByTime(11 * 60_000);
    await expect(validateOIDCJWT(await login())).resolves.toBeDefined();
    expect(error).toHaveBeenCalled();

    service.getLoginKeys.mockResolvedValue({ issuers: [] });
    vi.advanceTimersByTime(60_000);
    await expect(validateOIDCJWT(await login())).rejects.toBeDefined();
  });
});

describe('counting accepted tokens', () => {
  it('reports each kind once a minute, without the token or the account', async () => {
    const { validateOIDCJWT } = await load();
    const login = await sign(mainKey, {
      aud: 'urn:lobehub:chat',
      client_id: 'lobehub-cli',
      iss: 'https://app.test/oidc',
    });
    await validateOIDCJWT(login, { verifier: 'trpc' });
    await validateOIDCJWT(login, { verifier: 'trpc' });
    await validateOIDCJWT(await sign(mainKey, { purpose: 'cli-sandbox' }), { verifier: 'webapi' });
    await validateOIDCJWT(await sign(mainKey, { purpose: 'tunnel-access' })).catch(() => {});
    expect(service.reportTokenUsage).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(service.reportTokenUsage).toHaveBeenCalledExactlyOnceWith({
      usages: [
        {
          audiences: ['urn:lobehub:chat'],
          clientId: 'lobehub-cli',
          count: 2n,
          issuer: 'https://app.test/oidc',
          purpose: '',
          verifier: 'trpc',
        },
        {
          audiences: [],
          clientId: '',
          count: 1n,
          issuer: '',
          purpose: 'cli-sandbox',
          verifier: 'webapi',
        },
      ],
    });
  });

  it('never affects the login', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    service.reportTokenUsage.mockRejectedValue(new Error('unavailable'));
    const { validateOIDCJWT } = await load();

    await expect(validateOIDCJWT(await sign(mainKey, {}))).resolves.toBeDefined();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('counts nothing without the service', async () => {
    authEnv.OIDC_SERVICE_URL = undefined;
    const { validateOIDCJWT } = await load();
    await validateOIDCJWT(await sign(mainKey, {}));
    await vi.advanceTimersByTimeAsync(60_000);

    expect(service.reportTokenUsage).not.toHaveBeenCalled();
  });
});

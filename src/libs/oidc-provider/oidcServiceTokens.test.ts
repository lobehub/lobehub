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
vi.mock('@lobechat/proto/client', () => ({ createGoClient: () => service }));

const keySet = (...keys: { jwks: string }[]) =>
  JSON.stringify({ keys: keys.flatMap(({ jwks }) => JSON.parse(jwks).keys) });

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

const APP_ISSUER = 'https://app.test/oidc';
const LOGIN_ISSUER = 'https://id.test';
const INTERNAL_ISSUER = 'urn:lobehub:internal';

const LOGIN_KEYS = {
  issuers: [
    { issuer: APP_ISSUER, jwks: mainKey.jwks },
    { issuer: LOGIN_ISSUER, jwks: loginKey.jwks },
  ],
};

const now = () => Math.floor(Date.now() / 1000);

const sign = async (
  key: typeof mainKey,
  claims: Record<string, unknown>,
  header: { kid?: string } = { kid: key.kid },
) =>
  new SignJWT({ exp: now() + 60, iat: now(), sub: 'user-1', ...claims })
    .setProtectedHeader({ alg: 'RS256', ...header })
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
  service.getInternalKeys.mockResolvedValue({ jwks: keySet(mainKey, internalKey) });
  service.getLoginKeys.mockResolvedValue(LOGIN_KEYS);
  service.reportTokenUsage.mockResolvedValue({});
  Object.assign(authEnv, {
    INTERNAL_JWT_EXPIRATION: '30s',
    JWKS_KEY: undefined,
    OIDC_SERVICE_TOKEN: 'credential',
    OIDC_SERVICE_URL: 'http://oidc.test',
    OIDC_TOKEN_SERVICE_URL: undefined,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

const useOwnKey = () =>
  Object.assign(authEnv, {
    JWKS_KEY: JSON.stringify({ keys: [mainKey.jwk] }),
    OIDC_SERVICE_URL: undefined,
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
    useOwnKey();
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

  it('takes no token as a login that names its user in another claim than sub', async () => {
    const { validateOIDCJWT } = await load();
    const claims = {
      aud: 'urn:lobehub:other-service',
      iss: INTERNAL_ISSUER,
      purpose: 'other-service-request',
      sub: undefined,
      user_id: 'user-1',
    };

    for (const key of [mainKey, internalKey])
      await expect(validateOIDCJWT(await sign(key, claims))).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
        message: 'JWT token is missing user ID (sub)',
      });
  });

  it('checks internal tokens with the keys of the service', async () => {
    const { signInternalJWT, validateInternalJWT } = await load();

    expect(await validateInternalJWT(await signInternalJWT())).toBe(true);
  });

  it.each([
    ['a login', { iss: APP_ISSUER }],
    ['an internal token that names no issuer', { purpose: 'cli-sandbox' }],
    ['a token of a kind that only the deployment has', { iss: 'urn:lobehub:other', purpose: 'x' }],
  ])('takes %s with the key of the deployment', async (_, claims) => {
    const { validateOIDCJWT } = await load();

    await expect(validateOIDCJWT(await sign(mainKey, claims))).resolves.toBeDefined();
  });

  it('takes a review token, which has neither an issuer nor a purpose', async () => {
    const { verifyAcceptanceReviewJWT } = await load();
    const acceptanceId = '7f0c9a7e-0000-4000-8000-000000000001';
    const token = await sign(mainKey, {
      aud: `urn:lobehub:acceptance:${acceptanceId}`,
      client_id: 'lobehub-acceptance',
    });

    await expect(verifyAcceptanceReviewJWT(token)).resolves.toMatchObject({ acceptanceId });
  });

  it('never uses JWKS_KEY', async () => {
    const own = createKey('own');
    const sameId = createKey('main');
    authEnv.JWKS_KEY = JSON.stringify({ keys: [own.jwk, sameId.jwk] });
    const { validateOIDCJWT } = await load();

    await expect(validateOIDCJWT(await sign(mainKey, {}))).resolves.toBeDefined();
    for (const key of [own, sameId])
      await expect(validateOIDCJWT(await sign(key, {}))).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
      });
  });

  it('fetches the keys once for many tokens', async () => {
    const { validateOIDCJWT } = await load();
    const useTokens = async () => {
      const tokens = [await sign(mainKey, {}), await sign(loginKey, { iss: LOGIN_ISSUER })];
      await Promise.all([...tokens, ...tokens].map((token) => validateOIDCJWT(token)));
    };
    await useTokens();
    vi.advanceTimersByTime(9 * 60_000);
    await useTokens();

    expect(service.getInternalKeys).toHaveBeenCalledTimes(1);
    expect(service.getLoginKeys).toHaveBeenCalledTimes(1);
  });

  it('nobody waits when the keys are fetched again', async () => {
    const { validateOIDCJWT } = await load();
    const token = await sign(mainKey, {});
    await validateOIDCJWT(token);

    vi.setSystemTime(Date.now() + 11 * 60_000);
    service.getLoginKeys.mockReturnValue(new Promise(() => {}));
    await expect(validateOIDCJWT(await sign(mainKey, {}))).resolves.toBeDefined();
    expect(service.getLoginKeys).toHaveBeenCalledTimes(2);
  }, 5000);

  it('calls a token that is none invalid, even without keys', async () => {
    const { validateOIDCJWT } = await load();

    await expect(validateOIDCJWT('not-a-token')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it.each([
    ['logins', { iss: APP_ISSUER }],
    ['internal tokens', { purpose: 'cli-sandbox' }],
  ])('asks again when only one of two answers had the new key for %s', async (kind, claims) => {
    const added = createKey('added');
    const internal = { jwks: keySet(mainKey, added) };
    const login = { issuers: [{ issuer: APP_ISSUER, jwks: keySet(mainKey, added) }] };
    // The other answer came from a replica that still has the old settings.
    if (kind === 'logins') service.getInternalKeys.mockResolvedValue(internal);
    else service.getLoginKeys.mockResolvedValue(login);
    const { validateOIDCJWT } = await load();
    await validateOIDCJWT(await sign(mainKey, {}));

    service.getInternalKeys.mockResolvedValue(internal);
    service.getLoginKeys.mockResolvedValue(login);
    vi.advanceTimersByTime(16_000);
    await expect(validateOIDCJWT(await sign(added, claims))).resolves.toBeDefined();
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
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (let round = 0; round < 2; round++) {
      await expect(validateOIDCJWT(login)).rejects.toMatchObject({
        name: 'TokenKeysUnavailableError',
      });
      await expect(validateInternalJWT(internal)).rejects.toMatchObject({
        name: 'TokenKeysUnavailableError',
      });
    }
    expect(service.getLoginKeys).toHaveBeenCalledTimes(1);

    // Soon after, because until then nobody can sign in.
    service.getLoginKeys.mockResolvedValue(LOGIN_KEYS);
    vi.advanceTimersByTime(1000);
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

    service.getLoginKeys.mockResolvedValue({ issuers: LOGIN_KEYS.issuers.slice(0, 1) });
    vi.advanceTimersByTime(60_000);
    await validateOIDCJWT(await login()); // Has the keys fetched again, without waiting.
    await vi.advanceTimersByTimeAsync(0);
    await expect(validateOIDCJWT(await login())).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });
});

describe('waiting for the keys at the start', () => {
  const wait = async () => {
    const { waitForVerificationKeys } = await import('./tokenKeys');
    const done = vi.fn();
    void waitForVerificationKeys().then(done);
    await vi.advanceTimersByTimeAsync(0);
    return done;
  };

  it('ends with the first keys, which then need no request', async () => {
    expect(await wait()).toHaveBeenCalled();

    const { validateOIDCJWT } = await load();
    service.getLoginKeys.mockRejectedValue(new Error('unavailable'));
    await expect(validateOIDCJWT(await sign(mainKey, {}))).resolves.toBeDefined();
    expect(service.getLoginKeys).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['fails', () => Promise.reject(new Error('unavailable'))],
    ['has no keys', () => Promise.resolve({ issuers: [] })],
  ])('goes on while the service %s, without a flood of requests', async (_, answer) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    service.getInternalKeys.mockResolvedValue({ jwks: keySet() });
    service.getLoginKeys.mockImplementation(answer);
    const done = await wait();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(done).not.toHaveBeenCalled();
    expect(service.getLoginKeys.mock.calls.length).toBeGreaterThan(3);
    expect(service.getLoginKeys.mock.calls.length).toBeLessThan(15);

    service.getInternalKeys.mockResolvedValue({ jwks: keySet(mainKey, internalKey) });
    service.getLoginKeys.mockResolvedValue(LOGIN_KEYS);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(done).toHaveBeenCalled();
  });

  it('has nothing to wait for without the service', async () => {
    useOwnKey();
    expect(await wait()).toHaveBeenCalled();
    expect(service.getLoginKeys).not.toHaveBeenCalled();
  });
});

describe('a service that only signs internal tokens', () => {
  const own = createKey('own');

  beforeEach(() => {
    Object.assign(authEnv, {
      JWKS_KEY: JSON.stringify({ keys: [own.jwk] }),
      OIDC_SERVICE_URL: undefined,
      OIDC_TOKEN_SERVICE_URL: 'http://oidc.test',
    });
  });

  it('signs them, and this server takes them', async () => {
    const { signInternalJWT, signUserJWT, validateInternalJWT } = await load();

    expect(decodeProtectedHeader(await signUserJWT('user-1')).kid).toBe('internal');
    expect(await validateInternalJWT(await signInternalJWT())).toBe(true);
  });

  it('leaves logins to the key of this server, whether the service answers or not', async () => {
    service.getLoginKeys.mockRejectedValue(new Error('unavailable'));
    const { getJWKS, validateOIDCJWT } = await load();

    expect(getJWKS()).toMatchObject({ keys: [{ kid: 'own' }] });
    await expect(
      validateOIDCJWT(await sign(own, { iss: 'https://app.example.com/oidc' })),
    ).resolves.toMatchObject({ userId: 'user-1' });
    expect(service.getLoginKeys).not.toHaveBeenCalled();
  });

  it('takes its own logins from before keys had ids while the service does not answer', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    service.getLoginKeys.mockRejectedValue(new Error('unavailable'));
    const { validateOIDCJWT } = await load();

    await expect(validateOIDCJWT(await sign(own, {}, {}))).resolves.toMatchObject({
      userId: 'user-1',
    });
    expect(service.getLoginKeys).not.toHaveBeenCalled();

    // Another key may be one of the service, so the token is not called invalid.
    await expect(validateOIDCJWT(await sign(mainKey, {}, {}))).rejects.toMatchObject({
      name: 'TokenKeysUnavailableError',
    });
  });

  it('does not call an internal token invalid when the keys cannot be fetched', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    service.getInternalKeys.mockRejectedValue(new Error('unavailable'));
    const { validateInternalJWT } = await load();
    const token = await sign(internalKey, { iss: INTERNAL_ISSUER, purpose: 'lobe-internal-call' });

    await expect(validateInternalJWT(token)).rejects.toMatchObject({
      name: 'TokenKeysUnavailableError',
    });
  });

  it('takes them on a server without a key of its own', async () => {
    Object.assign(authEnv, { JWKS_KEY: undefined });
    const { signInternalJWT, validateInternalJWT } = await load();

    expect(await validateInternalJWT(await signInternalJWT())).toBe(true);
  });

  it('is waited for at the start, and told which tokens are in use', async () => {
    const { waitForVerificationKeys } = await import('./tokenKeys');
    await waitForVerificationKeys();
    expect(service.getInternalKeys).toHaveBeenCalledTimes(1);

    const { validateOIDCJWT } = await load();
    await validateOIDCJWT(await sign(own, {}));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(service.reportTokenUsage).toHaveBeenCalledTimes(1);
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
    useOwnKey();
    const { validateOIDCJWT } = await load();
    await validateOIDCJWT(await sign(mainKey, {}));
    await vi.advanceTimersByTimeAsync(60_000);

    expect(service.reportTokenUsage).not.toHaveBeenCalled();
  });
});

// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const A = 'a'.repeat(32);
const B = 'b'.repeat(32);

describe('internalRpcEnv', () => {
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const load = async (
    tokens: string | undefined,
    port: string | undefined = '3313',
    tls: { dir?: string; port?: string } = {},
  ) => {
    vi.stubEnv('INTERNAL_TLS_DIR', tls.dir);
    vi.stubEnv('INTERNAL_TLS_PORT', tls.port);
    vi.stubEnv('INTERNAL_RPC_PORT', port);
    vi.stubEnv('INTERNAL_RPC_TOKENS', tokens);
    return { ...(await import('../internalRpc')).internalRpcEnv };
  };

  it('names every caller, also twice while a token is replaced', async () => {
    await expect(load(`oidc=${A}, oidc=${B}\n`)).resolves.toEqual({
      INTERNAL_RPC_PORT: 3313,
      INTERNAL_RPC_TOKENS: [
        { name: 'oidc', token: A },
        { name: 'oidc', token: B },
      ],
      INTERNAL_TLS_PORT: 8443,
    });
  });

  it('is off without a port, also when the credentials are there', async () => {
    const { INTERNAL_RPC_PORT } = await load(`oidc=${A}`, '');

    expect(INTERNAL_RPC_PORT).toBeUndefined();
  });

  it('opens the port for tokens beside a certificate only when somebody has a token', async () => {
    const tls = { dir: '/etc/lobehub/internal-tls' };

    await expect(load(undefined, '3313', tls)).resolves.toMatchObject({
      INTERNAL_RPC_PORT: undefined,
      INTERNAL_RPC_TOKENS: [],
      INTERNAL_TLS_DIR: tls.dir,
      INTERNAL_TLS_PORT: 8443,
    });
    vi.resetModules();
    await expect(load(`oidc=${A}`, '3313', { ...tls, port: '9443' })).resolves.toMatchObject({
      INTERNAL_RPC_PORT: 3313,
      INTERNAL_RPC_TOKENS: [{ name: 'oidc', token: A }],
      INTERNAL_TLS_PORT: 9443,
    });
  });

  it('still needs tokens with a certificate, once one is there in a wrong form', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(load(A, '3313', { dir: '/tls' })).rejects.toThrow(/Invalid environment/);
  });

  it.each(['0', '65536', 'yes', ':3313'])('does not start with the port %s', async (port) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(load(`oidc=${A}`, port)).rejects.toThrow(/Invalid environment variables/);
  });

  it.each([
    ['a port but nobody who may call', undefined],
    ['a token without a name', A],
    ['a short token', `oidc=${A.slice(1)}`],
    ['a line break in a token', `oidc=${A}\n${A}`],
    ['an unknown form of name', `OIDC=${A}`],
    ['one token for two callers', `oidc=${A},other=${A}`],
    ['an empty pair', `oidc=${A},`],
  ])('does not start with %s, and does not log it', async (_, value) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(load(value)).rejects.toThrow(/Invalid environment variables/);
    expect(JSON.stringify(logged.mock.calls)).not.toContain(A.slice(1));
  });
});

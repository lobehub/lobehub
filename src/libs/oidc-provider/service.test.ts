// @vitest-environment node
import {
  ClientService,
  GrantService,
  InteractionService,
  TokenService,
} from '@lobechat/proto/oidc';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { authEnv, createGoClient } = vi.hoisted(() => ({
  authEnv: {} as Record<string, string | undefined>,
  createGoClient: vi.fn(),
}));
vi.mock('@/envs/auth', () => ({ authEnv }));
vi.mock('@lobechat/proto/client', () => ({ createGoClient }));

const load = () => import('./service');
const SIGN_IN_SERVICES = [ClientService, GrantService, InteractionService];

beforeEach(() => {
  vi.resetModules();
  createGoClient.mockReset().mockImplementation((_, { baseUrl }) => ({ baseUrl }));
  Object.assign(authEnv, {
    OIDC_SERVICE_TOKEN: 'credential',
    OIDC_SERVICE_URL: undefined,
    OIDC_TOKEN_SERVICE_URL: undefined,
  });
});

describe('the OIDC service of a deployment', () => {
  it('is not used without an address', async () => {
    const { oidcServiceClient, oidcServiceTarget } = await load();

    expect(oidcServiceTarget()).toBeUndefined();
    for (const service of [...SIGN_IN_SERVICES, TokenService])
      expect(oidcServiceClient(service)).toBeUndefined();
  });

  it('does everything with OIDC_SERVICE_URL', async () => {
    authEnv.OIDC_SERVICE_URL = 'http://oidc';
    const { oidcServiceClient, oidcServiceTarget } = await load();

    expect(oidcServiceTarget()).toEqual({ baseUrl: 'http://oidc', token: 'credential' });
    for (const service of [...SIGN_IN_SERVICES, TokenService])
      expect(oidcServiceClient(service)).toEqual({ baseUrl: 'http://oidc' });
  });

  it('has no part in signing in with only OIDC_TOKEN_SERVICE_URL', async () => {
    authEnv.OIDC_TOKEN_SERVICE_URL = 'http://tokens';
    const { oidcServiceClient, oidcServiceTarget } = await load();

    expect(oidcServiceTarget()).toBeUndefined();
    for (const service of SIGN_IN_SERVICES) expect(oidcServiceClient(service)).toBeUndefined();
    expect(oidcServiceClient(TokenService)).toEqual({ baseUrl: 'http://tokens' });
  });

  it.each(['OIDC_SERVICE_URL', 'OIDC_TOKEN_SERVICE_URL'])(
    'needs a credential with %s',
    async (name) => {
      Object.assign(authEnv, { OIDC_SERVICE_TOKEN: undefined, [name]: 'http://oidc' });
      const { oidcServiceClient } = await load();

      expect(() => oidcServiceClient(TokenService)).toThrow('OIDC_SERVICE_TOKEN is required');
    },
  );
});

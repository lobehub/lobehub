// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { HostedLogin, HostedLoginUpdate } from '@/database/models/hostedAgentLogin';
import { OAuthInvalidGrantError } from '@/server/services/oauthDeviceFlow';

import { CodexHostedLoginExpiredError, CodexHostedLoginService } from '../index';

const DAY = 24 * 60 * 60 * 1000;

const model = vi.hoisted(() => ({
  find: vi.fn(),
  remove: vi.fn(),
  save: vi.fn(),
  withCredentials: vi.fn(),
}));

vi.mock('@/database/models/hostedAgentLogin', () => ({
  HostedAgentLoginModel: vi.fn(function () {
    return model;
  }),
}));

const oauth = {
  initiateDeviceCode: vi.fn(),
  pollForToken: vi.fn(),
  refreshAccessToken: vi.fn(),
};
const service = () => new CodexHostedLoginService({} as never, 'user-1', oauth as never);

const jwt = (claims: object) =>
  `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;

/** Keep one login and apply what the service returns, as the model does under its lock. */
const holdLogin = (login: { account?: object; expiresAt: number }) => {
  const state: HostedLogin = {
    account: { enabled: true, id: 'acc-1', planTier: 'pro', status: 'active', ...login.account },
    credentials: {
      accessToken: 'access-1',
      accountId: 'chatgpt-1',
      expiresAt: login.expiresAt,
      refreshToken: 'refresh-1',
    },
  } as never;
  model.find.mockImplementation(async () => state.account);
  model.withCredentials.mockImplementation(
    async (use: (login: HostedLogin) => Promise<HostedLoginUpdate | undefined>) => {
      const update = await use(state);
      if (update?.credentials) state.credentials = update.credentials;
      if (update?.expired) state.account = { ...state.account, status: 'expired' };
      return state;
    },
  );
  return state;
};

const fetchMock = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  fetchMock.mockResolvedValue({ ok: true });
  vi.stubGlobal('fetch', fetchMock);
});

describe('issueRunSecret', () => {
  it('hands a run the access token and its account, never the refresh token', async () => {
    holdLogin({ expiresAt: Date.now() + 9 * DAY });

    const secret = await service().issueRunSecret();

    expect(secret).toMatchObject({
      accountId: 'chatgpt-1',
      planType: 'pro',
      token: 'access-1',
      type: 'chatgpt-auth-tokens',
    });
    expect(JSON.stringify(secret)).not.toContain('refresh-1');
    expect(oauth.refreshAccessToken).not.toHaveBeenCalled();
  });

  it('refreshes a token with less than two days left and keeps the rotated pair', async () => {
    const state = holdLogin({ expiresAt: Date.now() + DAY });
    oauth.refreshAccessToken.mockResolvedValue({
      accessToken: 'access-2',
      expiresIn: 864_000,
      refreshToken: 'refresh-2',
    });

    expect((await service().issueRunSecret())?.token).toBe('access-2');
    expect(oauth.refreshAccessToken).toHaveBeenCalledWith(expect.anything(), 'refresh-1');
    expect(state.credentials).toMatchObject({ accountId: 'chatgpt-1', refreshToken: 'refresh-2' });
  });

  it('runs on the token in hand while the provider is unreachable', async () => {
    holdLogin({ expiresAt: Date.now() + DAY });
    oauth.refreshAccessToken.mockRejectedValue(new Error('503'));
    expect((await service().issueRunSecret())?.token).toBe('access-1');
  });

  it('asks to sign in again once the grant is dead and the token has run out', async () => {
    const state = holdLogin({ expiresAt: Date.now() - DAY });
    oauth.refreshAccessToken.mockRejectedValue(new OAuthInvalidGrantError('invalid_grant'));

    await expect(service().issueRunSecret()).rejects.toBeInstanceOf(CodexHostedLoginExpiredError);
    expect(state.account.status).toBe('expired');

    // The dead refresh token is not tried again.
    await expect(service().issueRunSecret()).rejects.toBeInstanceOf(CodexHostedLoginExpiredError);
    expect(oauth.refreshAccessToken).toHaveBeenCalledTimes(1);
  });

  it('issues nothing without a login, or with one its owner turned off', async () => {
    model.find.mockResolvedValue(undefined);
    expect(await service().issueRunSecret()).toBeUndefined();
    holdLogin({ account: { enabled: false }, expiresAt: Date.now() + 9 * DAY });
    expect(await service().issueRunSecret()).toBeUndefined();
    expect(await service().getAccount()).toBeUndefined();
  });
});

describe('poll', () => {
  it('stores the login of the account that signed in and revokes the one it replaces', async () => {
    oauth.pollForToken.mockResolvedValue({
      status: 'success',
      tokens: {
        accessToken: 'access-1',
        accountId: 'chatgpt-1',
        expiresIn: 864_000,
        idToken: jwt({
          'email': 'me@example.com',
          'https://api.openai.com/auth': { chatgpt_plan_type: 'plus' },
        }),
        refreshToken: 'refresh-1',
      },
    });
    model.save.mockImplementation(async (identity: object) => ({
      account: { ...identity, enabled: true, id: 'acc-1', status: 'active' },
      replaced: [{ accessToken: 'old', refreshToken: 'refresh-old' }],
    }));

    const result = await service().poll('code');

    expect(result).toEqual({
      account: {
        email: 'me@example.com',
        expired: false,
        externalAccountId: 'chatgpt-1',
        id: 'acc-1',
        planTier: 'plus',
      },
      status: 'success',
    });
    expect(model.save).toHaveBeenCalledWith(
      expect.objectContaining({ externalAccountId: 'chatgpt-1' }),
      expect.objectContaining({ accountId: 'chatgpt-1', refreshToken: 'refresh-1' }),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'https://auth.openai.com/oauth/revoke',
      expect.anything(),
    );
    expect(String(fetchMock.mock.calls[0][1].body)).toContain('token=refresh-old');
  });

  it('stores nothing while the code is not entered yet', async () => {
    oauth.pollForToken.mockResolvedValue({ status: 'pending' });
    expect(await service().poll('code')).toEqual({ status: 'pending' });
    expect(model.save).not.toHaveBeenCalled();
  });
});

it('knows the account that holds the login, also while it is turned off', async () => {
  holdLogin({ account: { enabled: false }, expiresAt: Date.now() + 9 * DAY });
  expect(await service().getAccount()).toBeUndefined();
  expect(await service().isKeptOn('acc-1')).toBe(true);
  expect(await service().isKeptOn('acc-2')).toBe(false);
});

it('signs out here even when the provider cannot be reached', async () => {
  model.remove.mockResolvedValue([{ accessToken: 'a', refreshToken: 'refresh-1' }]);
  fetchMock.mockRejectedValue(new Error('offline'));
  await expect(service().signOut()).resolves.toBeUndefined();
  expect(model.remove).toHaveBeenCalled();
});

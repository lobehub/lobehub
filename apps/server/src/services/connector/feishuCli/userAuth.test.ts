import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  beginFeishuUserAuthorization,
  FeishuReauthorizationRequiredError,
  pollFeishuUserAuthorization,
  refreshFeishuUserToken,
  toFeishuUserTokens,
} from './userAuth';

const APP = { appId: 'cli_app', appSecret: 'secret', brand: 'feishu' as const };

const mockFetch = (status: number, body: unknown) => {
  const fetchMock = vi
    .fn()
    .mockResolvedValue(
      new Response(JSON.stringify(body), {
        headers: { 'content-type': 'application/json' },
        status,
      }),
    );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('beginFeishuUserAuthorization', () => {
  it('requests a device code with the app as HTTP Basic client', async () => {
    const fetchMock = mockFetch(200, {
      device_code: 'dev',
      expires_in: 300,
      interval: 3,
      user_code: 'ABCD',
      verification_uri_complete: 'https://accounts.feishu.cn/verify?code=ABCD',
    });

    const result = await beginFeishuUserAuthorization(APP, 'base:app:read offline_access');

    expect(result).toEqual({
      deviceCode: 'dev',
      expiresIn: 300,
      interval: 3,
      url: 'https://accounts.feishu.cn/verify?code=ABCD',
      userCode: 'ABCD',
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://accounts.feishu.cn/oauth/v1/device_authorization');
    expect(init.headers.Authorization).toBe(
      `Basic ${Buffer.from('cli_app:secret').toString('base64')}`,
    );
    expect(new URLSearchParams(init.body).get('scope')).toBe('base:app:read offline_access');
  });

  it('uses the Lark accounts origin for Lark apps', async () => {
    const fetchMock = mockFetch(200, { device_code: 'd', verification_uri: 'https://x' });
    await beginFeishuUserAuthorization({ ...APP, brand: 'lark' }, 'offline_access');
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://accounts.larksuite.com/oauth/v1/device_authorization',
    );
  });

  it('surfaces the provider error', async () => {
    mockFetch(400, { error: 'invalid_scope', error_description: 'scope not enabled' });
    await expect(beginFeishuUserAuthorization(APP, 'x')).rejects.toThrow('scope not enabled');
  });
});

describe('pollFeishuUserAuthorization', () => {
  it.each([
    [{ error: 'authorization_pending' }, { status: 'pending' }],
    [{ error: 'slow_down' }, { slowDown: true, status: 'pending' }],
    [{ error: 'access_denied' }, { message: 'access_denied', status: 'denied' }],
    [{ error: 'expired_token' }, { message: 'expired_token', status: 'expired' }],
    [{ error: 'weird' }, { message: 'weird', status: 'error' }],
  ])('maps %o', async (body, expected) => {
    mockFetch(400, body);
    expect(await pollFeishuUserAuthorization(APP, 'dev')).toEqual(expected);
  });

  it('returns tokens on success', async () => {
    const fetchMock = mockFetch(200, {
      access_token: 'u-1',
      expires_in: 7200,
      refresh_token: 'r-1',
      scope: 'base:app:read',
    });

    const result = await pollFeishuUserAuthorization(APP, 'dev');

    expect(result.status).toBe('success');
    if (result.status === 'success') {
      expect(result.tokens.accessToken).toBe('u-1');
      expect(result.tokens.refreshToken).toBe('r-1');
    }
    const params = new URLSearchParams(fetchMock.mock.calls[0][1].body);
    expect(params.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:device_code');
    expect(params.get('client_secret')).toBe('secret');
  });
});

describe('refreshFeishuUserToken', () => {
  it('refreshes with a JSON body', async () => {
    const fetchMock = mockFetch(200, { access_token: 'u-2', refresh_token: 'r-2' });
    const tokens = await refreshFeishuUserToken(APP, 'r-1');
    expect(tokens.accessToken).toBe('u-2');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      client_id: 'cli_app',
      client_secret: 'secret',
      grant_type: 'refresh_token',
      refresh_token: 'r-1',
    });
  });

  it('requires reauthorization when the grant is refused', async () => {
    mockFetch(400, { error: 'invalid_grant' });
    await expect(refreshFeishuUserToken(APP, 'r-1')).rejects.toBeInstanceOf(
      FeishuReauthorizationRequiredError,
    );
  });

  it('keeps the grant on transient failures', async () => {
    mockFetch(503, { error: 'server_error' });
    const error = await refreshFeishuUserToken(APP, 'r-1').catch((e) => e);
    expect(error).not.toBeInstanceOf(FeishuReauthorizationRequiredError);
  });
});

describe('toFeishuUserTokens', () => {
  it('falls back to Feishu default lifetimes', () => {
    expect(toFeishuUserTokens({ access_token: 'a', refresh_token: 'r' }, 1000)).toEqual({
      accessToken: 'a',
      expiresAt: 1000 + 7200 * 1000,
      refreshToken: 'r',
      refreshTokenExpiresAt: 1000 + 604_800 * 1000,
    });
  });
});

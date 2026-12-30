// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { generateTrustedClientToken } from '@/libs/trusted-client';
import { TrustedClientUnavailableError } from '@/libs/trusted-client/errors';

import { fetchMarketUserInfo, getMarketIdentityHeaders, readFromMarket } from './identity';

vi.mock('@/libs/trusted-client', () => ({ generateTrustedClientToken: vi.fn() }));

const URL = 'https://market.test/api/v1/agents/a/forks';
const identity = { accessToken: 'own-token', userInfo: { userId: 'user-1' } };
const unavailable = new TrustedClientUnavailableError(new Error('connect ECONNREFUSED'));

const fetchMock = vi.fn();
const answer = (status: number, body: unknown = {}) =>
  fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  vi.mocked(generateTrustedClientToken).mockReset().mockResolvedValue('trust-token');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('getMarketIdentityHeaders', () => {
  it('prefers the trusted client token over the access token', async () => {
    expect(await getMarketIdentityHeaders(identity)).toEqual({
      'Content-Type': 'application/json',
      'x-lobe-trust-token': 'trust-token',
    });
  });

  it('uses the access token when trusted clients are not configured', async () => {
    vi.mocked(generateTrustedClientToken).mockResolvedValue(undefined);

    expect(await getMarketIdentityHeaders(identity)).toEqual({
      'Authorization': 'Bearer own-token',
      'Content-Type': 'application/json',
    });
  });

  it('fails when there should be a trusted client token and none can be had', async () => {
    vi.mocked(generateTrustedClientToken).mockRejectedValue(unavailable);

    await expect(getMarketIdentityHeaders(identity)).rejects.toBe(unavailable);
  });
});

describe('readFromMarket', () => {
  it('reads public content anonymously when no token can be had', async () => {
    vi.mocked(generateTrustedClientToken).mockRejectedValue(unavailable);
    answer(200, { items: [] });

    const response = await readFromMarket(URL, identity);

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith(URL, {
      headers: { 'Content-Type': 'application/json' },
      method: 'GET',
    });
  });

  it.each([401, 403, 404])(
    'reports the missing token, not the %s an anonymous caller gets',
    async (status) => {
      vi.mocked(generateTrustedClientToken).mockRejectedValue(unavailable);
      answer(status);

      await expect(readFromMarket(URL, identity)).rejects.toBe(unavailable);
    },
  );

  it('leaves the answer to an identified caller alone', async () => {
    answer(404);

    expect((await readFromMarket(URL, identity)).status).toBe(404);
  });
});

describe('fetchMarketUserInfo', () => {
  it('returns the account of an identified user', async () => {
    answer(200, { accountId: 7, sub: 'user-1' });

    expect(await fetchMarketUserInfo(identity)).toEqual({ accountId: 7, sub: 'user-1' });
  });

  it.each([401, 403, 404])('returns null when the Market answers %i', async (status) => {
    answer(status);

    expect(await fetchMarketUserInfo(identity)).toBeNull();
  });

  it('returns null without asking when the user has no Market identity', async () => {
    expect(await fetchMarketUserInfo({})).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails instead of returning null when nobody can say who the user is', async () => {
    for (const status of [429, 500, 502, 503, 504]) {
      answer(status);
      await expect(fetchMarketUserInfo(identity)).rejects.toBeInstanceOf(
        TrustedClientUnavailableError,
      );
    }

    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    await expect(fetchMarketUserInfo(identity)).rejects.toBeInstanceOf(
      TrustedClientUnavailableError,
    );

    vi.mocked(generateTrustedClientToken).mockRejectedValue(unavailable);
    await expect(fetchMarketUserInfo(identity)).rejects.toBe(unavailable);
  });
});

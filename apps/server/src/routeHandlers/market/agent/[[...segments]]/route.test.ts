// @vitest-environment node
import { MarketSDK } from '@lobehub/market-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RouteRequest } from '@/server/utils/routeRequest';

import { GET, POST } from './route';

// The real SDK over a stubbed fetch, so the errors are the ones Market answers turn into.
vi.mock('@/server/services/market', () => ({
  MarketService: {
    createFromRequest: async () => ({
      market: new MarketSDK({ accessToken: 'token', baseURL: 'https://market.test' }),
    }),
  },
}));

const fetchMock = vi.fn();

const call = (handler: typeof GET, method: string, ...segments: string[]) =>
  handler(
    new Request(`https://test.com/market/agent/${segments.join('/')}`, {
      method,
    }) as unknown as RouteRequest,
    { params: Promise.resolve({ segments }) },
  );

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fetchMock.mockReset();
});

describe('/market/agent', () => {
  it('answers 404 for a slug Market does not know', async () => {
    fetchMock.mockResolvedValue(Response.json({ message: 'Agent not found' }, { status: 404 }));

    const response = await call(GET, 'GET', 'no-such-agent');

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: 'get_agent_detail_failed',
      message: 'Agent not found',
      status: 'error',
    });
  });

  it.each([
    [403, 403],
    [429, 429],
    // A credential Market rejected is ours to fix, and a Market outage is a real failure.
    [401, 500],
    [503, 500],
  ])('turns a Market %i into %i', async (upstream, expected) => {
    fetchMock.mockResolvedValue(Response.json({ message: 'Nope' }, { status: upstream }));

    expect((await call(GET, 'GET', 'some-agent')).status).toBe(expected);
  });

  it('keeps the Market status for a write action', async () => {
    fetchMock.mockResolvedValue(Response.json({ message: 'Agent not found' }, { status: 404 }));

    const response = await call(POST, 'POST', 'no-such-agent', 'publish');

    expect(response.status).toBe(404);
    expect((await response.json()).error).toBe('publish_agent_failed');
  });

  it('stays a 500 when Market cannot be reached', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));

    expect((await call(GET, 'GET', 'some-agent')).status).toBe(500);
  });
});

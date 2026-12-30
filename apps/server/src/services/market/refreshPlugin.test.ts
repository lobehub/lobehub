// @vitest-environment node
import { MarketAPIError } from '@lobehub/market-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MarketService } from './index';

describe('MarketService.refreshPlugin', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('POSTs to /api/v1/user/plugins/:identifier/refresh with caller auth headers', async () => {
    const payload = {
      hasReadme: true,
      identifier: 'acme-mcp',
      license: 'MIT',
      repositoryUrl: 'https://github.com/acme/mcp',
      stars: 10,
      status: 'succeeded',
      updated: true,
      version: '1.0.0',
    };
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify(payload), { status: 200 }));

    const service = new MarketService({ accessToken: 'tok-123' });
    const result = await service.refreshPlugin('acme-mcp');

    expect(result).toEqual(payload);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(String(url)).toMatch(/\/api\/v1\/user\/plugins\/acme-mcp\/refresh$/);
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>).Accept).toBe('application/json');
  });

  it('throws MarketAPIError with upstream status and error message on failure', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'GitHub repo not found (404)', reason: 'not_found' }), {
        status: 404,
        statusText: 'Not Found',
      }),
    );

    const service = new MarketService({ accessToken: 'tok-123' });
    const err = await service.refreshPlugin('missing-mcp').catch((e) => e);

    expect(err).toBeInstanceOf(MarketAPIError);
    expect(err.status).toBe(404);
    expect(err.message).toBe('GitHub repo not found (404)');
  });
});

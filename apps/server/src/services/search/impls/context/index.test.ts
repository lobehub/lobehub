// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ContextImpl } from './index';

const createMockResponse = (body: object, ok = true, status = 200, statusText = 'OK') =>
  ({
    ok,
    status,
    statusText,
    json: vi.fn().mockResolvedValue(body),
    text: vi.fn().mockResolvedValue(JSON.stringify(body)),
  }) as unknown as Response;

describe('ContextImpl', () => {
  let impl: ContextImpl;

  beforeEach(() => {
    impl = new ContextImpl();
    vi.stubGlobal('fetch', vi.fn());
    process.env.CONTEXT_DEV_API_KEY = 'test-context-api-key';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.CONTEXT_DEV_API_KEY;
  });

  it('should return mapped results for a successful query', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      createMockResponse({
        results: [
          {
            description: 'Context.dev search docs',
            published_at: '2026-10-30T00:00:00Z',
            title: 'Search Docs',
            url: 'https://docs.context.dev/search/web',
          },
        ],
      }),
    );

    const result = await impl.query('context search');

    expect(fetch).toHaveBeenCalledWith(
      'https://api.context.dev/v1/search',
      expect.objectContaining({
        headers: {
          'Authorization': 'Bearer test-context-api-key',
          'Content-Type': 'application/json',
        },
        method: 'POST',
      }),
    );
    expect(result.resultNumbers).toBe(1);
    expect(result.results[0]).toMatchObject({
      category: 'general',
      content: 'Context.dev search docs',
      engines: ['context'],
      parsedUrl: 'docs.context.dev',
      publishedDate: '2026-10-30T00:00:00Z',
      title: 'Search Docs',
      url: 'https://docs.context.dev/search/web',
    });
  });

  it('should throw TRPCError on HTTP failure', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response('Unauthorized', { status: 401, statusText: 'Unauthorized' }),
    );

    await expect(impl.query('test')).rejects.toThrow('Context.dev request failed: Unauthorized');
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { context } from '../context';

describe('context crawler', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...originalEnv };
    delete process.env.CONTEXT_DEV_API_KEY;
    global.fetch = vi.fn();
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('should crawl a URL and return markdown content', async () => {
    process.env.CONTEXT_DEV_API_KEY = 'ctxt-test-key';
    const longMarkdown = 'This is extracted markdown content from Context.dev. '.repeat(4);

    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          markdown: { data: longMarkdown },
          metadata: { description: 'Test desc', title: 'Test Page' },
        }),
        { status: 200 },
      ),
    );

    const result = await context('https://example.com/article', { filterOptions: {} });

    expect(fetch).toHaveBeenCalledWith(
      'https://api.context.dev/v1/web/scrape',
      expect.objectContaining({
        headers: {
          'Authorization': 'Bearer ctxt-test-key',
          'Content-Type': 'application/json',
        },
        method: 'POST',
      }),
    );
    expect(result).toEqual({
      content: longMarkdown,
      contentType: 'text',
      description: 'Test desc',
      length: longMarkdown.length,
      siteName: 'example.com',
      title: 'Test Page',
      url: 'https://example.com/article',
    });
  });

  it('should return undefined when markdown content is missing or too short', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ markdown: { data: 'short' } }), { status: 200 }),
    );
    expect(await context('https://example.com/short', { filterOptions: {} })).toBeUndefined();

    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 }));
    expect(await context('https://example.com/empty', { filterOptions: {} })).toBeUndefined();
  });

  it('should throw PageNotFoundError on 404 and HTTP error on 500', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(null, { status: 404, statusText: 'Not Found' }),
    );
    await expect(context('https://example.com/404', { filterOptions: {} })).rejects.toThrow(
      'Not Found',
    );

    vi.mocked(fetch).mockResolvedValueOnce(
      new Response('Server Error', { status: 500, statusText: 'Internal Server Error' }),
    );
    await expect(context('https://example.com/500', { filterOptions: {} })).rejects.toThrow(
      'Context.dev request failed with status 500',
    );
  });
});

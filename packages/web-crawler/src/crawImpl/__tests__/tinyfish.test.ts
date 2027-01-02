import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createMockResponse } from '../../test-utils';
import {
  BlockedPageError,
  NetworkConnectionError,
  PageNotFoundError,
  TimeoutError,
} from '../../utils/errorType';
import { tinyfish } from '../tinyfish';

vi.mock('../../utils/withTimeout', () => ({
  DEFAULT_TIMEOUT: 30000,
  withTimeout: vi.fn(),
}));

const longText = 'This is a test article with enough content to pass the length check. '.repeat(3);

describe('tinyfish crawler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.TINYFISH_API_KEY;
  });

  it('should return page content as markdown text', async () => {
    process.env.TINYFISH_API_KEY = 'test-api-key';

    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockResolvedValue(
      createMockResponse({
        errors: [],
        results: [
          {
            description: 'A description',
            final_url: 'https://example.com/final',
            text: longText,
            title: 'Test Article',
            url: 'https://example.com',
          },
        ],
      }) as any,
    );

    const result = await tinyfish('https://example.com', { filterOptions: {} });

    expect(result).toEqual({
      content: longText,
      contentType: 'text',
      description: 'A description',
      length: longText.length,
      siteName: 'example.com',
      title: 'Test Article',
      url: 'https://example.com/final',
    });
    expect(withTimeout).toHaveBeenCalledWith(expect.any(Function), 30000);
  });

  it('should send the URL, markdown format and API key header', async () => {
    process.env.TINYFISH_API_KEY = 'test-api-key';
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockImplementation(async (fn) => {
      await fn(new AbortController().signal);
      return createMockResponse({ results: [] }) as any;
    });

    await tinyfish('https://example.com', { filterOptions: {} });

    expect(fetchMock).toHaveBeenCalledWith('https://api.fetch.tinyfish.ai', {
      body: JSON.stringify({
        format: 'markdown',
        per_url_timeout_ms: 30000,
        urls: ['https://example.com'],
      }),
      headers: { 'Content-Type': 'application/json', 'X-API-Key': 'test-api-key' },
      method: 'POST',
      signal: expect.any(AbortSignal),
    });
    vi.unstubAllGlobals();
  });

  it('should return undefined when the page failed with a non-404 error', async () => {
    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockResolvedValue(
      createMockResponse({
        errors: [{ error: 'bot_blocked', url: 'https://example.com' }],
        results: [],
      }) as any,
    );

    const result = await tinyfish('https://example.com', { filterOptions: {} });

    expect(result).toBeUndefined();
  });

  it.each([404, 410])(
    'should throw PageNotFoundError when the page returned %i',
    async (status) => {
      const { withTimeout } = await import('../../utils/withTimeout');
      vi.mocked(withTimeout).mockResolvedValue(
        createMockResponse({
          errors: [{ error: 'page_not_found', status, url: 'https://example.com' }],
          results: [],
        }) as any,
      );

      const error = await tinyfish('https://example.com', { filterOptions: {} }).catch((e) => e);

      expect(error).toBeInstanceOf(PageNotFoundError);
      expect(error.status).toBe(status);
    },
  );

  it('should return undefined for short content', async () => {
    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockResolvedValue(
      createMockResponse({
        results: [{ text: 'Too short', title: 'Short', url: 'https://example.com' }],
      }) as any,
    );

    const result = await tinyfish('https://example.com', { filterOptions: {} });

    expect(result).toBeUndefined();
  });

  it('should throw BlockedPageError for a challenge page', async () => {
    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockResolvedValue(
      createMockResponse({
        results: [
          {
            text: 'Just a moment... Checking your browser before accessing the site.',
            title: 'Just a moment...',
            url: 'https://example.com',
          },
        ],
      }) as any,
    );

    await expect(tinyfish('https://example.com', { filterOptions: {} })).rejects.toThrow(
      BlockedPageError,
    );
  });

  it('should throw PageNotFoundError for 404 status', async () => {
    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockResolvedValue(
      createMockResponse('', { ok: false, status: 404, statusText: 'Not Found' }) as any,
    );

    await expect(tinyfish('https://example.com', { filterOptions: {} })).rejects.toThrow(
      PageNotFoundError,
    );
  });

  it('should throw for other HTTP errors', async () => {
    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockResolvedValue(
      createMockResponse('', {
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
      }) as any,
    );

    await expect(tinyfish('https://example.com', { filterOptions: {} })).rejects.toThrow(
      'TinyFish request failed with status 500: Internal Server Error',
    );
  });

  it('should throw NetworkConnectionError for fetch failures', async () => {
    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockRejectedValue(new TypeError('fetch failed'));

    await expect(tinyfish('https://example.com', { filterOptions: {} })).rejects.toThrow(
      NetworkConnectionError,
    );
  });

  it('should throw TimeoutError when request times out', async () => {
    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockRejectedValue(new TimeoutError('Request timeout'));

    await expect(tinyfish('https://example.com', { filterOptions: {} })).rejects.toThrow(
      TimeoutError,
    );
  });
});

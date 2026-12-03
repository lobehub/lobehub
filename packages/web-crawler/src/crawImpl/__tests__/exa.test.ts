import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createMockResponse } from '../../test-utils';
import {
  BlockedPageError,
  NetworkConnectionError,
  PageNotFoundError,
  TimeoutError,
} from '../../utils/errorType';
import { exa } from '../exa';

// Mock dependencies
vi.mock('../../utils/withTimeout', () => ({
  DEFAULT_TIMEOUT: 30000,
  withTimeout: vi.fn(),
}));

describe('exa crawler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.EXA_API_KEY;
    delete process.env.EXA_URL;
  });

  it('should successfully crawl content with API key', async () => {
    process.env.EXA_API_KEY = 'test-api-key';

    const mockResponse = createMockResponse({
      requestId: 'test-request-id',
      results: [
        {
          id: 'test-id',
          title: 'Test Article',
          url: 'https://example.com',
          text: 'This is a test article with enough content to pass the length check. '.repeat(3),
          author: 'Test Author',
          publishedDate: '2023-01-01',
          summary: 'Test summary',
        },
      ],
    });

    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockResolvedValue(mockResponse as any);

    const result = await exa('https://example.com', { filterOptions: {} });

    expect(result).toEqual({
      content: 'This is a test article with enough content to pass the length check. '.repeat(3),
      contentType: 'text',
      length: 'This is a test article with enough content to pass the length check. '.repeat(3)
        .length,
      siteName: 'example.com',
      title: 'Test Article',
      url: 'https://example.com',
    });

    expect(withTimeout).toHaveBeenCalledWith(expect.any(Function), 30000);
  });

  it('should handle missing API key', async () => {
    // API key is undefined
    const mockResponse = createMockResponse({
      results: [
        {
          title: 'Test Article',
          url: 'https://example.com',
          text: 'Test content with sufficient length. '.repeat(5),
        },
      ],
    });

    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockResolvedValue(mockResponse as any);

    await exa('https://example.com', { filterOptions: {} });

    // Check that fetch was called with empty API key header
    expect(withTimeout).toHaveBeenCalledWith(expect.any(Function), 30000);
  });

  it('should return undefined when no results are returned', async () => {
    process.env.EXA_API_KEY = 'test-api-key';

    const mockResponse = createMockResponse({
      requestId: 'test-request-id',
      results: [],
    });

    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockResolvedValue(mockResponse as any);

    const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await exa('https://example.com', { filterOptions: {} });

    expect(result).toBeUndefined();
    expect(consoleSpy).toHaveBeenCalledWith(
      'Exa API returned no results for URL:',
      'https://example.com',
    );

    consoleSpy.mockRestore();
  });

  it('should throw BlockedPageError for a challenge page shorter than the minimum length', async () => {
    process.env.EXA_API_KEY = 'test-api-key';

    const mockResponse = createMockResponse({
      results: [{ title: 'Access Denied', url: 'https://example.com', text: 'Reference #18.2f' }],
    });

    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockResolvedValue(mockResponse as any);

    await expect(exa('https://example.com', { filterOptions: {} })).rejects.toThrow(
      BlockedPageError,
    );
  });

  it('should return undefined for short content', async () => {
    process.env.EXA_API_KEY = 'test-api-key';

    const mockResponse = createMockResponse({
      results: [
        {
          title: 'Test Article',
          url: 'https://example.com',
          text: 'Short', // Content too short
        },
      ],
    });

    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockResolvedValue(mockResponse as any);

    const result = await exa('https://example.com', { filterOptions: {} });

    expect(result).toBeUndefined();
  });

  it('should throw PageNotFoundError for 404 status', async () => {
    process.env.EXA_API_KEY = 'test-api-key';

    const mockResponse = createMockResponse('Not Found', {
      ok: false,
      status: 404,
      statusText: 'Not Found',
    });

    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockResolvedValue(mockResponse as any);

    await expect(exa('https://example.com', { filterOptions: {} })).rejects.toThrow(
      PageNotFoundError,
    );
  });

  it('should throw error for other HTTP errors', async () => {
    process.env.EXA_API_KEY = 'test-api-key';

    const mockResponse = createMockResponse('', {
      ok: false,
      status: 500,
      statusText: 'Internal Server Error',
    });

    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockResolvedValue(mockResponse as any);

    await expect(exa('https://example.com', { filterOptions: {} })).rejects.toThrow(
      'Exa request failed with status 500: Internal Server Error',
    );
  });

  it('should throw NetworkConnectionError for fetch failures', async () => {
    process.env.EXA_API_KEY = 'test-api-key';

    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockRejectedValue(new TypeError('fetch failed'));

    await expect(exa('https://example.com', { filterOptions: {} })).rejects.toThrow(
      NetworkConnectionError,
    );
  });

  it('should throw TimeoutError when request times out', async () => {
    process.env.EXA_API_KEY = 'test-api-key';

    const timeoutError = new TimeoutError('Request timeout');

    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockRejectedValue(timeoutError);

    await expect(exa('https://example.com', { filterOptions: {} })).rejects.toThrow(TimeoutError);
  });

  it('should rethrow unknown errors', async () => {
    process.env.EXA_API_KEY = 'test-api-key';

    const unknownError = new Error('Unknown error');

    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockRejectedValue(unknownError);

    await expect(exa('https://example.com', { filterOptions: {} })).rejects.toThrow(
      'Unknown error',
    );
  });

  it('should throw ResponseBodyParseError when JSON parsing fails', async () => {
    process.env.EXA_API_KEY = 'test-api-key';

    const mockResponse = createMockResponse('not json', { ok: true });
    mockResponse.json = vi.fn().mockRejectedValue(new Error('Invalid JSON'));
    mockResponse.clone.mockReturnValue({
      ...mockResponse,
      json: vi.fn().mockRejectedValue(new Error('Invalid JSON')),
      text: vi.fn().mockResolvedValue('not json'),
    });

    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockResolvedValue(mockResponse as any);

    await expect(exa('https://example.com', { filterOptions: {} })).rejects.toThrow(
      'Exa returned non-JSON response: not json',
    );
  });

  it('should use result URL when available', async () => {
    process.env.EXA_API_KEY = 'test-api-key';

    const mockResponse = createMockResponse({
      results: [
        {
          title: 'Test Article',
          url: 'https://redirected.example.com',
          text: 'Test content with sufficient length. '.repeat(5),
        },
      ],
    });

    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockResolvedValue(mockResponse as any);

    const result = await exa('https://example.com', { filterOptions: {} });

    expect(result?.url).toBe('https://redirected.example.com');
  });

  it('should fallback to original URL when result URL is missing', async () => {
    process.env.EXA_API_KEY = 'test-api-key';

    const mockResponse = createMockResponse({
      results: [
        {
          title: 'Test Article',
          text: 'Test content with sufficient length. '.repeat(5),
          // url is missing
        },
      ],
    });

    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockResolvedValue(mockResponse as any);

    const result = await exa('https://example.com', { filterOptions: {} });

    expect(result?.url).toBe('https://example.com');
  });

  it('should use EXA_URL from env when set', async () => {
    process.env.EXA_URL = 'https://exa-proxy.example.com';

    const fetchMock = vi.fn().mockResolvedValue(
      createMockResponse({
        results: [{ text: 'Proxy content. '.repeat(10), title: 'T', url: 'https://example.com' }],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockImplementation((fn) => fn(new AbortController().signal));

    await exa('https://example.com', { filterOptions: {} });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://exa-proxy.example.com/contents',
      expect.objectContaining({ method: 'POST' }),
    );

    vi.unstubAllGlobals();
  });
});

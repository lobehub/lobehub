import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createMockResponse } from '../../test-utils';
import { NetworkConnectionError, PageNotFoundError, TimeoutError } from '../../utils/errorType';
import { contextdev } from '../contextdev';

vi.mock('../../utils/withTimeout', () => ({
  DEFAULT_TIMEOUT: 30000,
  withTimeout: vi.fn(),
}));

describe('contextdev crawler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.CONTEXT_DEV_API_KEY;
    delete process.env.CONTEXT_DEV_BASE_URL;
  });

  it('should successfully crawl markdown content with API key', async () => {
    process.env.CONTEXT_DEV_API_KEY = 'ctxt_test_key';
    const markdown = 'This is a test markdown content with enough length to pass validation. '.repeat(
      3,
    );

    const mockResponse = createMockResponse({
      markdown: {
        data: markdown,
        requested: true,
        source: 'html-conversion',
        success: true,
      },
      metadata: {
        description: 'Test description',
        title: 'Test Article',
      },
      request_id: 'req-123',
    });

    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockResolvedValue(mockResponse as any);

    const result = await contextdev('https://example.com', { filterOptions: {} });

    expect(result).toEqual({
      content: markdown,
      contentType: 'text',
      description: 'Test description',
      length: markdown.length,
      siteName: 'example.com',
      title: 'Test Article',
      url: 'https://example.com',
    });
    expect(withTimeout).toHaveBeenCalledWith(expect.any(Function), 30000);
  });

  it('should return undefined when markdown content is too short', async () => {
    const mockResponse = createMockResponse({
      markdown: {
        data: 'Too short',
        requested: true,
        success: true,
      },
    });

    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockResolvedValue(mockResponse as any);

    const result = await contextdev('https://example.com', { filterOptions: {} });
    expect(result).toBeUndefined();
  });

  it('should return undefined when markdown.success is false', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mockResponse = createMockResponse({
      markdown: {
        data: null,
        error_code: 'SCRAPE_FAILED',
        message: 'Failed to render',
        requested: true,
        success: false,
      },
    });

    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockResolvedValue(mockResponse as any);

    const result = await contextdev('https://example.com', { filterOptions: {} });
    expect(result).toBeUndefined();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('should throw PageNotFoundError on 404', async () => {
    const mockResponse = new Response('Not Found', { status: 404, statusText: 'Not Found' });

    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockResolvedValue(mockResponse as any);

    await expect(contextdev('https://example.com', { filterOptions: {} })).rejects.toThrow(
      PageNotFoundError,
    );
  });

  it('should propagate timeout and network errors', async () => {
    const { withTimeout } = await import('../../utils/withTimeout');
    vi.mocked(withTimeout).mockRejectedValueOnce(new TimeoutError('Request timed out'));

    await expect(contextdev('https://example.com', { filterOptions: {} })).rejects.toThrow(
      TimeoutError,
    );

    vi.mocked(withTimeout).mockRejectedValueOnce(new TypeError('fetch failed'));

    await expect(contextdev('https://example.com', { filterOptions: {} })).rejects.toThrow(
      NetworkConnectionError,
    );
  });
});

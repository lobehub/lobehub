import { describe, expect, it, vi } from 'vitest';

import { BlockedPageError } from '../../utils/errorType';
import * as withTimeoutModule from '../../utils/withTimeout';
import { browserless } from '../browserless';

// Mock withTimeout to just call the factory function directly (bypassing real timeout)
vi.spyOn(withTimeoutModule, 'withTimeout').mockImplementation((fn) =>
  fn(new AbortController().signal),
);

describe('browserless', () => {
  it('reports missing configuration without exposing environment names', async () => {
    const originalEnv = { ...process.env };
    process.env = { ...originalEnv };
    delete process.env.BROWSERLESS_URL;
    delete process.env.BROWSERLESS_TOKEN;

    await expect(browserless('https://example.com', { filterOptions: {} })).rejects.toThrow(
      'The browserless crawler is not configured',
    );

    process.env = originalEnv;
  });

  it('should throw NetworkConnectionError on fetch failed', async () => {
    process.env.BROWSERLESS_TOKEN = 'test-token';
    global.fetch = vi.fn().mockRejectedValue(new TypeError('fetch failed'));

    const { NetworkConnectionError } = await import('../../utils/errorType');
    await expect(browserless('https://example.com', { filterOptions: {} })).rejects.toThrow(
      NetworkConnectionError,
    );
  });

  it('should return undefined when content is empty', async () => {
    process.env.BROWSERLESS_TOKEN = 'test-token';
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: vi.fn().mockResolvedValue('<html></html>'),
    } as any);

    const result = await browserless('https://example.com', { filterOptions: {} });
    expect(result).toBeUndefined();
  });

  it.each([
    [
      'a full-length challenge page',
      '<p>This website uses a security service to protect against malicious bots. This page is displayed while the website verifies you are not a bot.</p>',
    ],
    [
      'a challenge page shorter than the minimum length',
      '<p>Enable JavaScript and cookies to continue</p>',
    ],
    ['a challenge page with an empty body', ''],
  ])('should throw BlockedPageError for %s', async (_, body) => {
    process.env.BROWSERLESS_TOKEN = 'test-token';
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: vi
        .fn()
        .mockResolvedValue(
          `<html><head><title>Just a moment...</title></head><body>${body}</body></html>`,
        ),
    } as any);

    await expect(browserless('https://example.com', { filterOptions: {} })).rejects.toThrow(
      BlockedPageError,
    );
  });

  it('should return crawl result on successful fetch', async () => {
    process.env.BROWSERLESS_TOKEN = 'test-token';
    const longContent =
      'This is a test paragraph with enough content to pass the length check. '.repeat(3);
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: vi.fn().mockResolvedValue(`
        <html>
          <head>
            <title>Test Title</title>
            <meta name="description" content="Test Description">
          </head>
          <body>
            <p>${longContent}</p>
          </body>
        </html>
      `),
    } as any);

    const result = await browserless('https://example.com', { filterOptions: {} });

    expect(result).toEqual({
      content: expect.any(String),
      contentType: 'text',
      description: expect.any(String),
      length: expect.any(Number),
      siteName: undefined,
      title: 'Test Title',
      url: 'https://example.com',
    });
  });

  it('should include rejectRequestPattern in request payload', async () => {
    process.env.BROWSERLESS_TOKEN = 'test-token';
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: vi.fn().mockResolvedValue('<html><title>Test</title></html>'),
    });
    global.fetch = fetchMock;

    await browserless('https://example.com', { filterOptions: {} });

    const requestPayload = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(requestPayload.rejectRequestPattern).toEqual([
      '.*\\.(?!(html|css|js|json|xml|webmanifest|txt|md)(\\?|#|$))[\\w-]+(?:[\\?#].*)?$',
    ]);
  });

  it.each([
    'https://www.gov.cn/yaowen/liebiao/202612/content_7089122.htm',
    'https://www.weather.com.cn/weather/101190403.shtml',
    'https://github.com/anthropics/claude-code/releases/tag/v2.1.349',
    'https://arxiv.org/abs/2609.22259',
    'https://example.com/api/v1.2?format=json',
  ])(
    'should not send rejectRequestPattern when it would block the page itself: %s',
    async (url) => {
      process.env.BROWSERLESS_TOKEN = 'test-token';
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        statusText: 'OK',
        text: vi.fn().mockResolvedValue('<html><title>Test</title></html>'),
      });
      global.fetch = fetchMock;

      await browserless(url, { filterOptions: {} });

      const requestPayload = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(requestPayload.url).toBe(url);
      expect(requestPayload).not.toHaveProperty('rejectRequestPattern');
    },
  );

  it.each(['https://example.com/docs/getting-started', 'https://example.com/page.html#v1.2'])(
    'should keep rejectRequestPattern for page URLs it does not match: %s',
    async (url) => {
      process.env.BROWSERLESS_TOKEN = 'test-token';
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        statusText: 'OK',
        text: vi.fn().mockResolvedValue('<html><title>Test</title></html>'),
      });
      global.fetch = fetchMock;

      await browserless(url, { filterOptions: {} });

      const requestPayload = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(requestPayload.rejectRequestPattern).toHaveLength(1);
    },
  );

  it('should check long page URLs without slow regex backtracking', async () => {
    process.env.BROWSERLESS_TOKEN = 'test-token';
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: vi.fn().mockResolvedValue('<html><title>Test</title></html>'),
    });
    global.fetch = fetchMock;

    // Testing REJECT_REQUEST_PATTERN itself against this URL takes tens of seconds
    await browserless(`https://example.com/${'a'.repeat(200_000)}`, { filterOptions: {} });

    const requestPayload = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(requestPayload.rejectRequestPattern).toHaveLength(1);
  });

  it('should allow requests to permitted file types', async () => {
    const allowedExtensions = ['html', 'css', 'js', 'json', 'xml', 'webmanifest', 'txt', 'md'];
    const pattern = /.*\.(?!(html|css|js|json|xml|webmanifest|txt|md)(\?|#|$))[\w-]+(?:[?#].*)?$/;

    allowedExtensions.forEach((ext) => {
      expect(`file.${ext}`).not.toMatch(pattern);
      expect(`file.${ext}?param=value`).not.toMatch(pattern);
      expect(`file.${ext}#hash`).not.toMatch(pattern);
    });
  });

  it('should reject requests to non-permitted file types', async () => {
    const rejectedExtensions = ['jpg', 'png', 'gif', 'pdf', 'doc', 'mp4', 'wav'];
    const pattern = /.*\.(?!(html|css|js|json|xml|webmanifest|txt|md)(\?|#|$))[\w-]+(?:[?#].*)?$/;

    rejectedExtensions.forEach((ext) => {
      expect(`file.${ext}`).toMatch(pattern);
      expect(`file.${ext}?param=value`).toMatch(pattern);
      expect(`file.${ext}#hash`).toMatch(pattern);
    });
  });

  it('should call fetch with the base URL and content path', async () => {
    const originalEnv = { ...process.env };
    process.env.BROWSERLESS_TOKEN = 'test-token';
    global.fetch = vi.fn().mockImplementation((url) => {
      // BASE_URL is captured at module load time, so we verify fetch is called with /content path
      expect(url).toContain('/content');
      return Promise.resolve({
        ok: true,
        status: 200,
        statusText: 'OK',
        text: () => Promise.resolve('<html><title>Test</title></html>'),
      });
    });

    await browserless('https://example.com', { filterOptions: {} });

    expect(global.fetch).toHaveBeenCalled();

    process.env = originalEnv;
  });
});

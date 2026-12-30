import { beforeEach, describe, expect, it, vi } from 'vitest';

import { Crawler } from '../crawler';
import {
  BlockedPageError,
  CrawlerNotConfiguredError,
  HTTPStatusError,
  NetworkConnectionError,
  PageNotFoundError,
} from '../utils/errorType';

// Move mocks outside of test cases to avoid hoisting issues
vi.mock('../crawImpl', () => ({
  crawlImpls: {
    naive: vi.fn(),
    jina: vi.fn(),
    search1api: vi.fn(),
    browserless: vi.fn(),
  },
}));

vi.mock('../utils/appUrlRules', () => ({
  applyUrlRules: vi.fn().mockReturnValue({
    transformedUrl: 'https://example.com',
    filterOptions: {},
  }),
}));

describe('Crawler', () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    // Reset applyUrlRules to default (no impls override)
    const { applyUrlRules } = await import('../utils/appUrlRules');
    vi.mocked(applyUrlRules).mockReturnValue({
      transformedUrl: 'https://example.com',
      filterOptions: {},
    });
  });

  const crawler = new Crawler();

  it('should crawl successfully with default impls', async () => {
    const mockResult = {
      content: 'test content'.padEnd(101, ' '), // Ensure content length > 100
      contentType: 'text' as const,
      url: 'https://example.com',
    };

    const { crawlImpls } = await import('../crawImpl');
    vi.mocked(crawlImpls.naive).mockResolvedValue(mockResult);

    const result = await crawler.crawl({
      url: 'https://example.com',
    });

    expect(result).toEqual({
      crawler: 'naive',
      data: mockResult,
      originalUrl: 'https://example.com',
      transformedUrl: undefined,
    });
  });

  it('should use user provided impls', async () => {
    const mockResult = {
      content: 'test content'.padEnd(101, ' '), // Ensure content length > 100
      contentType: 'text' as const,
      url: 'https://example.com',
    };

    const { crawlImpls } = await import('../crawImpl');
    vi.mocked(crawlImpls.jina).mockResolvedValue(mockResult);

    const result = await crawler.crawl({
      impls: ['jina'],
      url: 'https://example.com',
    });

    expect(result).toEqual({
      crawler: 'jina',
      data: mockResult,
      originalUrl: 'https://example.com',
      transformedUrl: undefined,
    });
  });

  it('should handle crawl errors', async () => {
    const mockError = new Error('Crawl failed');
    mockError.name = 'CrawlError';

    const { crawlImpls } = await import('../crawImpl');
    vi.mocked(crawlImpls.naive).mockRejectedValue(mockError);
    vi.mocked(crawlImpls.jina).mockRejectedValue(mockError);
    vi.mocked(crawlImpls.browserless).mockRejectedValue(mockError);

    const result = await crawler.crawl({
      url: 'https://example.com',
    });

    expect(result).toEqual({
      crawler: 'browserless',
      data: {
        content: 'Fail to crawl the page. Error type: CrawlError, error message: Crawl failed',
        errorMessage: 'Crawl failed',
        errorType: 'CrawlError',
      },
      originalUrl: 'https://example.com',
      transformedUrl: undefined,
    });
  });

  it('keeps what an earlier impl found out when a later one is not configured', async () => {
    const { crawlImpls } = await import('../crawImpl');
    vi.mocked(crawlImpls.naive).mockRejectedValue(new NetworkConnectionError());
    vi.mocked(crawlImpls.browserless).mockRejectedValue(
      new CrawlerNotConfiguredError('browserless'),
    );

    const result = await crawler.crawl({
      impls: ['naive', 'browserless'],
      url: 'https://no-such-host.example',
    });

    expect(result).toMatchObject({
      crawler: 'naive',
      data: { errorType: 'NetworkConnectionError' },
    });
  });

  it('keeps the page failure when Search1API requires payment', async () => {
    const { crawlImpls } = await import('../crawImpl');
    vi.mocked(crawlImpls.naive).mockRejectedValue(new NetworkConnectionError());
    vi.mocked(crawlImpls.search1api).mockRejectedValue(new HTTPStatusError('billing details', 402));

    const result = await crawler.crawl({
      impls: ['naive', 'search1api'],
      url: 'https://no-such-host.example',
    });

    expect(result).toMatchObject({
      crawler: 'naive',
      data: { errorType: 'NetworkConnectionError' },
    });
  });

  it('does not expose payment details when Search1API is the only provider', async () => {
    const { crawlImpls } = await import('../crawImpl');
    vi.mocked(crawlImpls.search1api).mockRejectedValue(new HTTPStatusError('billing details', 402));

    const result = await crawler.crawl({ impls: ['search1api'], url: 'https://example.com' });

    expect(result.data).toMatchObject({
      errorMessage: 'The page reading service is unavailable. Try another source.',
      retryable: false,
    });
    expect(JSON.stringify(result)).not.toContain('billing details');
  });

  it('should handle transformed urls', async () => {
    const mockResult = {
      content: 'test content'.padEnd(101, ' '), // Ensure content length > 100
      contentType: 'text' as const,
      url: 'https://transformed.example.com',
    };

    const { crawlImpls } = await import('../crawImpl');
    vi.mocked(crawlImpls.naive).mockResolvedValue(mockResult);

    const { applyUrlRules } = await import('../utils/appUrlRules');
    vi.mocked(applyUrlRules).mockReturnValue({
      transformedUrl: 'https://transformed.example.com',
      filterOptions: {},
    });

    const result = await crawler.crawl({
      url: 'https://example.com',
    });

    expect(result).toEqual({
      crawler: 'naive',
      data: mockResult,
      originalUrl: 'https://example.com',
      transformedUrl: 'https://transformed.example.com',
    });
  });

  it('should merge filter options correctly', async () => {
    const mockResult = {
      content: 'test content'.padEnd(101, ' '), // Ensure content length > 100
      contentType: 'text' as const,
      url: 'https://example.com',
    };

    const { crawlImpls } = await import('../crawImpl');
    const mockCrawlImpl = vi.mocked(crawlImpls.naive).mockResolvedValue(mockResult);

    const { applyUrlRules } = await import('../utils/appUrlRules');
    vi.mocked(applyUrlRules).mockReturnValue({
      transformedUrl: 'https://example.com',
      filterOptions: { pureText: true },
    });

    await crawler.crawl({
      url: 'https://example.com',
      filterOptions: { enableReadability: true },
    });

    expect(mockCrawlImpl).toHaveBeenCalledWith('https://example.com', {
      filterOptions: {
        pureText: true,
        enableReadability: true,
      },
    });
  });

  it('should use rule impls when provided', async () => {
    const mockResult = {
      content: 'test content'.padEnd(101, ' '), // Ensure content length > 100
      contentType: 'text' as const,
      url: 'https://example.com',
    };

    const { crawlImpls } = await import('../crawImpl');
    vi.mocked(crawlImpls.jina).mockResolvedValue(mockResult);

    const { applyUrlRules } = await import('../utils/appUrlRules');
    vi.mocked(applyUrlRules).mockReturnValue({
      transformedUrl: 'https://example.com',
      filterOptions: {},
      impls: ['jina'],
    });

    const result = await crawler.crawl({
      url: 'https://example.com',
    });

    expect(result).toEqual({
      crawler: 'jina',
      data: mockResult,
      originalUrl: 'https://example.com',
      transformedUrl: undefined,
    });
  });

  it('should fall back to configured impls when rule impls are not in user-configured impls', async () => {
    const mockResult = {
      content: 'test content'.padEnd(101, ' '),
      contentType: 'text' as const,
      url: 'https://example.com',
    };

    const crawlerWithNaiveOnly = new Crawler({ impls: ['naive'] });

    const { crawlImpls } = await import('../crawImpl');
    vi.mocked(crawlImpls.naive).mockResolvedValue(mockResult);

    const { applyUrlRules } = await import('../utils/appUrlRules');
    vi.mocked(applyUrlRules).mockReturnValue({
      transformedUrl: 'https://example.com',
      filterOptions: {},
      impls: ['jina'],
    });

    const result = await crawlerWithNaiveOnly.crawl({
      url: 'https://example.com',
    });

    expect(result).toEqual({
      crawler: 'naive',
      data: mockResult,
      originalUrl: 'https://example.com',
      transformedUrl: undefined,
    });
  });

  it('should let url rules use urlRuleImpls outside the fallback impls', async () => {
    const mockResult = {
      content: 'test content'.padEnd(101, ' '),
      contentType: 'text' as const,
      url: 'https://example.com',
    };

    // Fallback order narrowed to naive, but rules may still pick any enabled impl
    const narrowedCrawler = new Crawler({ impls: ['naive'], urlRuleImpls: ['jina', 'naive'] });

    const { crawlImpls } = await import('../crawImpl');
    vi.mocked(crawlImpls.jina).mockResolvedValue(mockResult);

    const { applyUrlRules } = await import('../utils/appUrlRules');
    vi.mocked(applyUrlRules).mockReturnValue({
      transformedUrl: 'https://example.com',
      filterOptions: {},
      impls: ['jina'],
    });

    const result = await narrowedCrawler.crawl({ url: 'https://example.com' });

    expect(result.crawler).toBe('jina');
    expect(crawlImpls.naive).not.toHaveBeenCalled();
  });

  it('should skip results with content length <= 100', async () => {
    const mockResult = {
      content: 'short content', // Content length <= 100
      contentType: 'text' as const,
      url: 'https://example.com',
    };

    const { crawlImpls } = await import('../crawImpl');
    vi.mocked(crawlImpls.naive).mockResolvedValue(mockResult);
    vi.mocked(crawlImpls.jina).mockResolvedValue(mockResult);
    vi.mocked(crawlImpls.browserless).mockResolvedValue(mockResult);

    const result = await crawler.crawl({
      url: 'https://example.com',
    });

    expect(result).toEqual({
      crawler: 'browserless',
      data: {
        content:
          'Fail to crawl the page. Error type: EmptyCrawlResultError, error message: browserless returned empty or short content',
        errorMessage: 'browserless returned empty or short content',
        errorType: 'EmptyCrawlResultError',
      },
      originalUrl: 'https://example.com',
      transformedUrl: undefined,
    });
  });

  describe('preflight', () => {
    it('should reject an invalid url without calling any impl', async () => {
      const { crawlImpls } = await import('../crawImpl');

      const result = await crawler.crawl({ url: 'not a url at all' });

      expect(result.crawler).toBe('preflight');
      expect(result.data).toMatchObject({ errorType: 'InvalidUrlError', retryable: false });
      expect((result.data as any).content).toContain('Invalid URL');
      expect(crawlImpls.naive).not.toHaveBeenCalled();
      expect(crawlImpls.jina).not.toHaveBeenCalled();
    });

    it('should repair a bare domain by prepending https:// and report the transformed url', async () => {
      const mockResult = {
        content: 'test content'.padEnd(101, ' '),
        contentType: 'text' as const,
        url: 'https://example.com/docs',
      };

      const { crawlImpls } = await import('../crawImpl');
      vi.mocked(crawlImpls.naive).mockResolvedValue(mockResult);

      const { applyUrlRules } = await import('../utils/appUrlRules');
      vi.mocked(applyUrlRules).mockImplementation((url) => ({ transformedUrl: url }));

      const result = await crawler.crawl({ url: 'example.com/docs' });

      expect(applyUrlRules).toHaveBeenCalledWith('https://example.com/docs', expect.anything());
      expect(crawlImpls.naive).toHaveBeenCalledWith('https://example.com/docs', expect.anything());
      expect(result).toEqual({
        crawler: 'naive',
        data: mockResult,
        originalUrl: 'example.com/docs',
        transformedUrl: 'https://example.com/docs',
      });
    });

    it('should reject resource files (images / fonts / media) without calling any impl', async () => {
      const { crawlImpls } = await import('../crawImpl');

      for (const url of [
        'https://lobe.example.com:8443/app-icons/icon-512x512.png',
        'https://example.no/assets/logo.svg?v=3',
        'https://cdn.example.com/fonts/inter.woff2',
        'https://example.com/clip.mp4',
      ]) {
        const result = await crawler.crawl({ url });

        expect(result.crawler).toBe('preflight');
        expect(result.data).toMatchObject({
          errorType: 'UnsupportedContentError',
          retryable: false,
        });
      }

      expect(crawlImpls.naive).not.toHaveBeenCalled();
      expect(crawlImpls.jina).not.toHaveBeenCalled();
      expect(crawlImpls.search1api).not.toHaveBeenCalled();
    });
  });

  describe('dead links', () => {
    it('should stop trying other impls once a page is confirmed 404 and mark it non-retryable', async () => {
      const { crawlImpls } = await import('../crawImpl');
      vi.mocked(crawlImpls.jina).mockRejectedValue(new Error('jina failed'));
      vi.mocked(crawlImpls.naive).mockRejectedValue(new PageNotFoundError('Not Found', 404));

      const result = await crawler.crawl({ url: 'https://example.com/missing' });

      expect(crawlImpls.jina).toHaveBeenCalledTimes(1);
      expect(crawlImpls.naive).toHaveBeenCalledTimes(1);
      expect(crawlImpls.search1api).not.toHaveBeenCalled();
      expect(crawlImpls.browserless).not.toHaveBeenCalled();
      expect(result.crawler).toBe('naive');
      expect(result.data).toMatchObject({
        errorType: 'PageNotFoundError',
        errorMessage: 'Not Found',
        retryable: false,
      });
      expect((result.data as any).content).toContain('HTTP 404');
      expect((result.data as any).content).toContain('do not retry');
    });

    it('should treat 410 Gone the same way', async () => {
      const { crawlImpls } = await import('../crawImpl');
      vi.mocked(crawlImpls.jina).mockRejectedValue(new PageNotFoundError('Gone', 410));

      const result = await crawler.crawl({ url: 'https://example.com/removed' });

      expect(crawlImpls.naive).not.toHaveBeenCalled();
      expect((result.data as any).content).toContain('HTTP 410');
      expect(result.data).toMatchObject({ retryable: false });
    });
  });

  describe('retryable flag', () => {
    it('should leave transient failures retryable', async () => {
      const { crawlImpls } = await import('../crawImpl');
      const transient = new HTTPStatusError('Provider request failed with status 502', 502);
      vi.mocked(crawlImpls.naive).mockRejectedValue(transient);
      vi.mocked(crawlImpls.jina).mockRejectedValue(transient);
      vi.mocked(crawlImpls.search1api).mockRejectedValue(transient);
      vi.mocked(crawlImpls.browserless).mockRejectedValue(transient);

      const result = await crawler.crawl({ url: 'https://example.com' });

      expect(result.data).not.toHaveProperty('retryable');
      expect(result.data).toMatchObject({ errorType: 'HTTPStatusError' });
    });

    it('should mark a provider 4xx rejection (e.g. non-document content) non-retryable', async () => {
      const { crawlImpls } = await import('../crawImpl');
      const rejected = new HTTPStatusError(
        'Search1API request failed with status 400: Bad Request. Response: URL points to non-document content (image/svg+xml)',
        400,
      );
      vi.mocked(crawlImpls.naive).mockRejectedValue(rejected);
      vi.mocked(crawlImpls.jina).mockRejectedValue(rejected);
      vi.mocked(crawlImpls.search1api).mockRejectedValue(rejected);
      vi.mocked(crawlImpls.browserless).mockRejectedValue(rejected);

      const result = await crawler.crawl({ url: 'https://example.com' });

      expect(result.data).toMatchObject({ errorType: 'HTTPStatusError', retryable: false });
    });
  });

  describe('anti-bot challenge pages', () => {
    // What Jina Reader really answers (HTTP 200, code 200) for a Cloudflare-protected page
    const challengePage = {
      content:
        '![Image 1: Icon for blocked.example.com](https://blocked.example.com/favicon.ico)\n\n## blocked.example.com\n\n## Performing security verification\n\nThis website uses a security service to protect against malicious bots. This page is displayed while the website verifies you are not a bot.',
      contentType: 'text' as const,
      title: 'Just a moment...',
      url: 'https://example.com',
    };

    it('should not accept a challenge page as content and should try the next impl', async () => {
      const realPage = {
        content: 'real page content'.padEnd(101, ' '),
        contentType: 'text' as const,
        url: 'https://example.com',
      };

      const { crawlImpls } = await import('../crawImpl');
      vi.mocked(crawlImpls.jina).mockResolvedValue(challengePage);
      vi.mocked(crawlImpls.naive).mockResolvedValue(realPage);

      const result = await crawler.crawl({ url: 'https://example.com' });

      expect(result).toMatchObject({ crawler: 'naive', data: realPage });
    });

    it('should report a blocked page instead of a later unrelated failure', async () => {
      const { crawlImpls } = await import('../crawImpl');
      vi.mocked(crawlImpls.jina).mockResolvedValue(challengePage);
      vi.mocked(crawlImpls.naive).mockResolvedValue(undefined);
      vi.mocked(crawlImpls.search1api).mockRejectedValue(new HTTPStatusError('401', 401));
      vi.mocked(crawlImpls.browserless).mockRejectedValue(new Error('BROWSERLESS_URL missing'));

      const result = await crawler.crawl({ url: 'https://example.com' });

      expect(result.crawler).toBe('jina');
      expect(result.data).toMatchObject({ errorType: 'BlockedPageError', retryable: false });
      expect(result.data.content).toContain('anti-bot');
      expect(result.data.content).not.toContain('Performing security verification');
    });

    it('should treat a BlockedPageError thrown by an impl the same way', async () => {
      const { crawlImpls } = await import('../crawImpl');
      vi.mocked(crawlImpls.jina).mockRejectedValue(new BlockedPageError());
      vi.mocked(crawlImpls.naive).mockRejectedValue(new Error('timeout'));

      const result = await crawler.crawl({ url: 'https://example.com' });

      expect(result.crawler).toBe('jina');
      expect(result.data).toMatchObject({ errorType: 'BlockedPageError' });
    });

    it('should let a confirmed dead link outrank an earlier challenge page', async () => {
      const { crawlImpls } = await import('../crawImpl');
      vi.mocked(crawlImpls.jina).mockResolvedValue(challengePage);
      vi.mocked(crawlImpls.naive).mockRejectedValue(new PageNotFoundError('Not Found'));

      const result = await crawler.crawl({ url: 'https://example.com' });

      expect(result.crawler).toBe('naive');
      expect(result.data).toMatchObject({ errorType: 'PageNotFoundError' });
    });

    it('should keep a long page that only mentions a challenge phrase', async () => {
      const article = {
        content: `Why you see "Performing security verification" on some sites.\n\n${'Explanation. '.repeat(300)}`,
        contentType: 'text' as const,
        title: 'How Cloudflare challenges work',
        url: 'https://example.com',
      };

      const { crawlImpls } = await import('../crawImpl');
      vi.mocked(crawlImpls.jina).mockResolvedValue(article);

      const result = await crawler.crawl({ url: 'https://example.com' });

      expect(result).toMatchObject({ crawler: 'jina', data: article });
    });
  });
});

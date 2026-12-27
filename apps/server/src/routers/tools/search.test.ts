// @vitest-environment node
import { SEARCH_SEARXNG_NOT_CONFIG } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { toolsEnv } from '@/envs/tools';
import { SearXNGClient } from '@/server/services/search/impls/searxng/client';

import { SEARCH_IMAGE_BASE64_MAX_LENGTH, searchRouter } from './search';

// Mock removed: XOR payload is no longer used for authentication

vi.mock('@lobechat/web-crawler', () => ({
  Crawler: vi.fn().mockImplementation(function () {
    return {
      crawl: vi.fn().mockResolvedValue({ content: 'test content' }),
    };
  }),
}));

vi.mock('@/server/services/search/impls/searxng/client');

describe('searchRouter', () => {
  const mockContext = {
    userId: 'test-user-id',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    // @ts-ignore
    toolsEnv.SEARXNG_URL = 'http://test-searxng.com';
  });

  afterEach(() => {
    vi.mocked(toolsEnv).SEARCH_PROVIDERS = '';
  });

  describe('crawlPages', () => {
    it('should crawl multiple pages successfully', async () => {
      const caller = searchRouter.createCaller(mockContext as any);

      const result = await caller.crawlPages({
        urls: ['http://test1.com', 'http://test2.com'],
        impls: ['naive'],
      });

      expect(result.results).toHaveLength(2);
      expect(result.results[0]).toEqual({ content: 'test content' });
      expect(result.results[1]).toEqual({ content: 'test content' });
    });

    it('should accept all supported crawler implementations', async () => {
      const caller = searchRouter.createCaller(mockContext as any);

      const allImpls = [
        'browserless',
        'deepseek',
        'exa',
        'firecrawl',
        'jina',
        'naive',
        'search1api',
        'tavily',
      ] as const;
      for (const impl of allImpls) {
        const result = await caller.crawlPages({
          urls: ['http://test.com'],
          impls: [impl],
        });
        expect(result.results).toHaveLength(1);
      }
    });

    it('should work without specifying impls', async () => {
      const caller = searchRouter.createCaller(mockContext as any);

      const result = await caller.crawlPages({
        urls: ['http://test.com'],
      });

      expect(result.results).toHaveLength(1);
      expect(result.results[0]).toEqual({ content: 'test content' });
    });
  });

  describe('query', () => {
    it('should return error detail if SEARXNG_URL is not configured', async () => {
      // @ts-ignore
      toolsEnv.SEARXNG_URL = undefined;

      const caller = searchRouter.createCaller(mockContext as any);

      const result = await caller.query({
        query: 'test query',
      });

      expect(result).toMatchObject({
        errorDetail: SEARCH_SEARXNG_NOT_CONFIG,
        query: 'test query',
        resultNumbers: 0,
        results: [],
      });
    });

    it('should return search results successfully', async () => {
      const mockSearchResult = {
        results: [
          {
            title: 'Test Result',
            url: 'http://test.com',
            content: 'Test content',
          },
        ],
      };

      (SearXNGClient as any).mockImplementation(function () {
        return {
          search: vi.fn().mockResolvedValue(mockSearchResult),
        };
      });

      const caller = searchRouter.createCaller(mockContext as any);

      const result = await caller.query({
        optionalParams: {
          searchEngines: ['google'],
        },
        query: 'test query',
      });

      expect(result).toMatchObject({
        query: 'test query',
        results: [
          {
            title: 'Test Result',
            parsedUrl: 'test.com',
            url: 'http://test.com',
            content: 'Test content',
          },
        ],
      });
    });

    it('should work without specifying search engines', async () => {
      const mockSearchResult = {
        results: [
          {
            title: 'Test Result',
            url: 'http://test.com',
            content: 'Test content',
          },
        ],
      };

      (SearXNGClient as any).mockImplementation(function () {
        return {
          search: vi.fn().mockResolvedValue(mockSearchResult),
        };
      });

      const caller = searchRouter.createCaller(mockContext as any);

      const result = await caller.query({
        query: 'test query',
      });

      expect(result).toMatchObject({
        query: 'test query',
        results: [
          {
            title: 'Test Result',
            parsedUrl: 'test.com',
            url: 'http://test.com',
            content: 'Test content',
          },
        ],
      });
    });

    it('should return error detail when search fails', async () => {
      (SearXNGClient as any).mockImplementation(function () {
        return {
          search: vi.fn().mockRejectedValue(new Error('Search failed')),
        };
      });

      const caller = searchRouter.createCaller(mockContext as any);

      const result = await caller.query({
        query: 'test query',
      });

      expect(result).toMatchObject({
        errorDetail: 'Search failed',
        query: 'test query',
        resultNumbers: 0,
        results: [],
      });
    });
  });

  describe('webSearch', () => {
    it('keeps the legacy GET procedure and exposes image search as a POST mutation', () => {
      const procedures = (searchRouter as any)._def.procedures;

      expect(procedures.webSearch._def.type).toBe('query');
      expect(procedures.webSearchWithImage._def.type).toBe('mutation');
    });

    it('serves plain text searches through the legacy GET procedure', async () => {
      vi.mocked(toolsEnv).SEARCH_PROVIDERS = '';
      (SearXNGClient as any).mockImplementation(function () {
        return {
          search: vi.fn().mockResolvedValue({
            results: [
              {
                content: 'Test content',
                title: 'Test Result',
                url: 'https://example.com/result',
              },
            ],
          }),
        };
      });
      const caller = searchRouter.createCaller(mockContext as any);

      const result = await caller.webSearch({ query: 'test query' });

      expect(result).toMatchObject({
        query: 'test query',
        results: [expect.objectContaining({ title: 'Test Result' })],
      });
    });

    it('accepts image input through the POST mutation and validates region bounds', async () => {
      vi.mocked(toolsEnv).SEARCH_PROVIDERS = '';
      const caller = searchRouter.createCaller(mockContext as any);

      const result = await caller.webSearchWithImage({
        image: {
          region: { x_max: 1, x_min: 0, y_max: 1, y_min: 0 },
          url: 'https://example.com/ref.png',
        },
      });

      expect(result.query).toBe('');
      expect(result.errorDetail).toContain('ImageSearchNotSupported');

      await expect(
        caller.webSearchWithImage({
          image: { region: { x_min: 2 }, url: 'https://example.com/ref.png' },
        } as any),
      ).rejects.toThrow();
    });

    it('validates image url protocol, credentials, base64 content, and region ordering', async () => {
      vi.mocked(toolsEnv).SEARCH_PROVIDERS = '';
      const caller = searchRouter.createCaller(mockContext as any);

      for (const image of [
        {},
        { base64: '   ' },
        { url: 'ftp://example.com/a.png' },
        { url: 'https://user:pass@example.com/a.png' },
        { base64: 'not valid base64!' },
        { region: { x_max: 0.4, x_min: 0.5 }, url: 'https://example.com/a.png' },
        { region: { y_max: 0.4, y_min: 0.5 }, url: 'https://example.com/a.png' },
      ]) {
        await expect(caller.webSearchWithImage({ image } as any)).rejects.toThrow();
      }

      await expect(
        caller.webSearchWithImage({
          image: { base64: 'A'.repeat(SEARCH_IMAGE_BASE64_MAX_LENGTH + 1) },
        }),
      ).rejects.toThrow('16 MB');
    });

    it('accepts valid base64 and region bounds', async () => {
      vi.mocked(toolsEnv).SEARCH_PROVIDERS = '';
      const caller = searchRouter.createCaller(mockContext as any);

      const result = await caller.webSearchWithImage({
        image: {
          base64: 'QUJD',
          region: { x_max: 1, x_min: 0, y_max: 1, y_min: 0 },
        },
      });

      expect(result.errorDetail).toContain('ImageSearchNotSupported');
    });
  });
});

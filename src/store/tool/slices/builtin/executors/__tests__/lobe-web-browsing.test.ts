/**
 * Tests for Lobe Web Browsing Executor
 */
import { WebBrowsingApiName } from '@lobechat/builtin-tool-web-browsing';
import { SEARCH_SEARXNG_NOT_CONFIG } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { agentDocumentService } from '@/services/agentDocument';
import { webBrowsingService } from '@/services/webBrowsing';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import { type BuiltinToolContext } from '../../types';
import { webBrowsing } from '../lobe-web-browsing';

const chatState = vi.hoisted(() => ({
  activeDbMessages: [] as any[],
  dbMessagesMap: {} as Record<string, any[]>,
}));

vi.mock('@/store/chat', () => ({
  getChatStoreState: () => ({
    activeDbMessages: chatState.activeDbMessages,
    dbMessagesMap: chatState.dbMessagesMap,
  }),
}));

vi.mock('@/services/agentDocument', () => ({
  agentDocumentService: { associateDocument: vi.fn() },
}));
vi.mock('@/services/webBrowsing', () => ({
  webBrowsingService: {
    storeRemoteImages: vi.fn(),
    upsertCrawledDocument: vi.fn(),
  },
}));

// Mock searchService
const mockSearch = vi.fn();
const mockCrawlPages = vi.fn();
const mockImageUrlToBase64 = vi.fn();

vi.mock('@/services/search', () => ({
  searchService: {
    crawlPages: (...args: any[]) => mockCrawlPages(...args),
    webSearch: (...args: any[]) => mockSearch(...args),
  },
}));
vi.mock('@lobechat/utils/imageToBase64', () => ({
  imageUrlToBase64: (...args: any[]) => mockImageUrlToBase64(...args),
}));

describe('WebBrowsingExecutor', () => {
  const createContext = (overrides?: Partial<BuiltinToolContext>): BuiltinToolContext => ({
    messageId: 'test-message-id',
    operationId: 'test-operation-id',
    ...overrides,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    chatState.activeDbMessages = [];
    chatState.dbMessagesMap = {};
  });

  describe('identifier', () => {
    it('should have correct identifier', () => {
      expect(webBrowsing.identifier).toBe('lobe-web-browsing');
    });
  });

  describe('hasApi', () => {
    it('should return true for supported APIs', () => {
      expect(webBrowsing.hasApi(WebBrowsingApiName.search)).toBe(true);
      expect(webBrowsing.hasApi(WebBrowsingApiName.crawlSinglePage)).toBe(true);
      expect(webBrowsing.hasApi(WebBrowsingApiName.crawlMultiPages)).toBe(true);
      expect(webBrowsing.hasApi(WebBrowsingApiName.fetchSingleImage)).toBe(true);
      expect(webBrowsing.hasApi(WebBrowsingApiName.fetchMultiImage)).toBe(true);
    });

    it('should return false for unsupported APIs', () => {
      expect(webBrowsing.hasApi('unknownApi')).toBe(false);
    });
  });

  describe('getApiNames', () => {
    it('should return all supported API names', () => {
      const apiNames = webBrowsing.getApiNames();
      expect(apiNames).toContain(WebBrowsingApiName.search);
      expect(apiNames).toContain(WebBrowsingApiName.crawlSinglePage);
      expect(apiNames).toContain(WebBrowsingApiName.crawlMultiPages);
      expect(apiNames).toContain(WebBrowsingApiName.fetchSingleImage);
      expect(apiNames).toContain(WebBrowsingApiName.fetchMultiImage);
    });
  });

  describe('fetchImage', () => {
    it('stores a single public image server-side and attaches only the returned file URL', async () => {
      vi.mocked(webBrowsingService.storeRemoteImages).mockResolvedValue({
        results: [
          {
            bytes: 4,
            fileId: 'file_1',
            mediaType: 'image/png',
            sourceUrl: 'https://example.com/cat.png',
            url: 'https://app/f/file_1',
          },
        ],
      });

      const result = await webBrowsing.invoke(
        WebBrowsingApiName.fetchSingleImage,
        { url: 'https://example.com/cat.png' },
        createContext(),
      );

      expect(result.success).toBe(true);
      expect(webBrowsingService.storeRemoteImages).toHaveBeenCalledExactlyOnceWith([
        { url: 'https://example.com/cat.png' },
      ]);
      expect(mockImageUrlToBase64).not.toHaveBeenCalled();
      expect(result.state?.images).toEqual([
        {
          fileId: 'file_1',
          mediaType: 'image/png',
          url: 'https://app/f/file_1',
        },
      ]);
      expect(
        (result.state?.images as Array<{ url: string }>).every(
          (image) => !image.url.startsWith('data:'),
        ),
      ).toBe(true);
    });

    it('reports unsupported formats returned by the server and rejects non-http URLs', async () => {
      vi.mocked(webBrowsingService.storeRemoteImages).mockResolvedValue({
        results: [
          {
            error: 'unsupported image format; only JPEG, PNG, WebP, and GIF are supported',
            sourceUrl: 'https://example.com/icon.svg',
            url: 'https://example.com/icon.svg',
          },
        ],
      });

      const unsupported = await webBrowsing.invoke(
        WebBrowsingApiName.fetchSingleImage,
        { url: 'https://example.com/icon.svg' },
        createContext(),
      );
      expect(unsupported.success).toBe(false);
      expect(unsupported.content).toContain('unsupported image format');

      vi.clearAllMocks();
      const nonHttp = await webBrowsing.invoke(
        WebBrowsingApiName.fetchSingleImage,
        { url: 'file:///etc/passwd' },
        createContext(),
      );
      expect(nonHttp.success).toBe(false);
      expect(nonHttp.content).toContain('only http(s) URLs are supported');
      expect(webBrowsingService.storeRemoteImages).not.toHaveBeenCalled();
    });

    it('keeps only successful images when viewing multiple URLs', async () => {
      vi.mocked(webBrowsingService.storeRemoteImages).mockResolvedValue({
        results: [
          {
            bytes: 8,
            fileId: 'file_ok',
            mediaType: 'image/jpeg',
            sourceUrl: 'https://example.com/ok.jpg',
            url: 'https://app/f/file_ok',
          },
          {
            error: 'failed to fetch image',
            sourceUrl: 'https://example.com/broken.jpg',
            url: 'https://example.com/broken.jpg',
          },
        ],
      });

      const result = await webBrowsing.invoke(
        WebBrowsingApiName.fetchMultiImage,
        { urls: ['https://example.com/ok.jpg', 'https://example.com/broken.jpg'] },
        createContext(),
      );

      expect(result.success).toBe(true);
      expect(webBrowsingService.storeRemoteImages).toHaveBeenCalledExactlyOnceWith([
        { url: 'https://example.com/ok.jpg' },
        { url: 'https://example.com/broken.jpg' },
      ]);
      expect(result.content).toContain(
        '[1] https://example.com/ok.jpg -> attached as attached image #1 (image/jpeg, file file_ok)',
      );
      expect(result.content).toContain(
        '[2] https://example.com/broken.jpg -> failed: failed to fetch image',
      );
      expect(result.state?.images).toHaveLength(1);
      expect(result.state?.images).toEqual([
        { fileId: 'file_ok', mediaType: 'image/jpeg', url: 'https://app/f/file_ok' },
      ]);
    });

    it('reads a conversation attachment from the local desktop server and uploads it as a data URL', async () => {
      const localUrl = 'http://127.0.0.1:8080/local.png';
      chatState.dbMessagesMap[messageMapKey({ agentId: 'agent-a', topicId: 'topic-a' })] = [
        {
          id: 'msg_a',
          imageList: [{ id: 'file_local', url: localUrl }],
          role: 'user',
        },
      ];
      vi.mocked(webBrowsingService.storeRemoteImages).mockResolvedValue({
        results: [
          {
            bytes: 4,
            fileId: 'file_local',
            mediaType: 'image/png',
            sourceUrl: localUrl,
            url: 'https://app/f/file_local',
          },
        ],
      });
      mockImageUrlToBase64.mockResolvedValue({
        base64: 'QUJD',
        mimeType: 'image/png',
      });

      const result = await webBrowsing.invoke(
        WebBrowsingApiName.fetchSingleImage,
        { url: localUrl },
        createContext({ agentId: 'agent-a', messageId: 'msg_a', topicId: 'topic-a' }),
      );

      expect(result.success).toBe(true);
      expect(mockImageUrlToBase64).toHaveBeenCalledWith(localUrl, {
        maxBytes: 5 * 1024 * 1024,
      });
      expect(webBrowsingService.storeRemoteImages).toHaveBeenCalledExactlyOnceWith([
        { dataUrl: 'data:image/png;base64,QUJD', sourceUrl: localUrl },
      ]);
      expect(result.state?.images).toEqual([
        { fileId: 'file_local', mediaType: 'image/png', url: 'https://app/f/file_local' },
      ]);
    });

    it('sends a non-attachment 127.0.0.1 URL to the server without reading it locally', async () => {
      const localUrl = 'http://127.0.0.1:1234/other.png';
      chatState.dbMessagesMap[messageMapKey({ agentId: 'agent-a', topicId: 'topic-a' })] = [
        {
          id: 'msg_a',
          imageList: [{ id: 'file_local', url: 'http://127.0.0.1:9999/different.png' }],
          role: 'assistant',
        },
      ];
      vi.mocked(webBrowsingService.storeRemoteImages).mockResolvedValue({
        results: [
          {
            error: 'image URL is blocked by SSRF protection',
            sourceUrl: localUrl,
            url: localUrl,
          },
        ],
      });

      const result = await webBrowsing.invoke(
        WebBrowsingApiName.fetchSingleImage,
        { url: localUrl },
        createContext({ agentId: 'agent-a', messageId: 'msg_a', topicId: 'topic-a' }),
      );

      expect(result.success).toBe(false);
      expect(result.content).toContain('image URL is blocked by SSRF protection');
      expect(mockImageUrlToBase64).not.toHaveBeenCalled();
      expect(webBrowsingService.storeRemoteImages).toHaveBeenCalledExactlyOnceWith([
        { url: localUrl },
      ]);
    });

    it('reads group-chat message caches without an agentId for local attachments', async () => {
      const localUrl = 'http://127.0.0.1:8080/group.png';
      chatState.dbMessagesMap[messageMapKey({ agentId: '', groupId: 'group-1' })] = [
        {
          id: 'msg_group',
          imageList: [{ id: 'file_group', url: localUrl }],
          role: 'user',
        },
      ];
      vi.mocked(webBrowsingService.storeRemoteImages).mockResolvedValue({
        results: [
          {
            bytes: 4,
            fileId: 'file_group',
            mediaType: 'image/png',
            sourceUrl: localUrl,
            url: 'https://app/f/file_group',
          },
        ],
      });
      mockImageUrlToBase64.mockResolvedValue({
        base64: 'QUJD',
        mimeType: 'image/png',
      });

      const result = await webBrowsing.invoke(
        WebBrowsingApiName.fetchSingleImage,
        { url: localUrl },
        createContext({ groupId: 'group-1', messageId: 'msg_group' }),
      );

      expect(result.success).toBe(true);
      expect(mockImageUrlToBase64).toHaveBeenCalledWith(localUrl, {
        maxBytes: 5 * 1024 * 1024,
      });
      expect(webBrowsingService.storeRemoteImages).toHaveBeenCalledExactlyOnceWith([
        { dataUrl: 'data:image/png;base64,QUJD', sourceUrl: localUrl },
      ]);
    });

    it('returns stop when the signal is aborted', async () => {
      const abortController = new AbortController();
      abortController.abort();

      const result = await webBrowsing.invoke(
        WebBrowsingApiName.fetchSingleImage,
        { url: 'https://example.com/cat.png' },
        createContext({ signal: abortController.signal }),
      );

      expect(result).toEqual({ stop: true, success: false });
      expect(webBrowsingService.storeRemoteImages).not.toHaveBeenCalled();
    });
  });

  describe('search', () => {
    it('should return search results on success', async () => {
      const mockResults = {
        results: [{ title: 'Test Result', url: 'https://example.com', content: 'Test content' }],
      };
      mockSearch.mockResolvedValue(mockResults);

      const result = await webBrowsing.invoke(
        WebBrowsingApiName.search,
        { query: 'test query' },
        createContext(),
      );

      expect(result.success).toBe(true);
      expect(result.content).toBeDefined();
      expect(result.state).toEqual(mockResults);
    });

    it('should return stop when signal is aborted', async () => {
      const abortController = new AbortController();
      abortController.abort();

      const result = await webBrowsing.invoke(
        WebBrowsingApiName.search,
        { query: 'test query' },
        createContext({ signal: abortController.signal }),
      );

      expect(result.success).toBe(false);
      expect(result.stop).toBe(true);
    });

    it('should handle SearXNG not configured error', async () => {
      mockSearch.mockRejectedValue(new Error(SEARCH_SEARXNG_NOT_CONFIG));

      const result = await webBrowsing.invoke(
        WebBrowsingApiName.search,
        { query: 'test query' },
        createContext(),
      );

      expect(result.success).toBe(false);
      expect(result.error?.type).toBe('PluginSettingsInvalid');
      expect(result.error?.body?.provider).toBe('searxng');
    });

    it('should handle generic search errors', async () => {
      mockSearch.mockRejectedValue(new Error('Search failed'));

      const result = await webBrowsing.invoke(
        WebBrowsingApiName.search,
        { query: 'test query' },
        createContext(),
      );

      expect(result.success).toBe(false);
      expect(result.error?.type).toBe('PluginServerError');
      expect(result.error?.message).toBe('Search failed');
    });

    it('resolves image_N shorthand from the calling conversation instead of the active one', async () => {
      const ctx = createContext({
        agentId: 'agent-a',
        messageId: 'msg_assistant_a',
        topicId: 'topic-a',
      });
      chatState.dbMessagesMap[messageMapKey({ agentId: 'agent-a', topicId: 'topic-a' })] = [
        {
          id: 'msg_user_a',
          imageList: [{ id: 'file_a', url: 'https://example.com/topic-a.png' }],
          role: 'user',
        },
        { id: 'msg_assistant_a', role: 'assistant' },
      ];
      chatState.activeDbMessages = [
        {
          id: 'msg_user_b',
          imageList: [{ id: 'file_b', url: 'https://example.com/topic-b.png' }],
          role: 'user',
        },
      ];
      mockSearch.mockResolvedValue({
        costTime: 1,
        query: '',
        resultNumbers: 0,
        results: [],
      });

      const result = await webBrowsing.invoke(
        WebBrowsingApiName.search,
        { image: { ref: 'image_1' }, query: '' },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(mockSearch).toHaveBeenCalledWith(
        { image: { url: 'https://example.com/topic-a.png' }, query: '' },
        { signal: undefined },
      );
    });

    it('does not fall back to the active conversation when the calling message cache is missing', async () => {
      chatState.activeDbMessages = [
        {
          id: 'msg_user_b',
          imageList: [{ id: 'file_b', url: 'https://example.com/topic-b.png' }],
          role: 'user',
        },
      ];

      const result = await webBrowsing.invoke(
        WebBrowsingApiName.search,
        { image: { ref: 'image_1' }, query: '' },
        createContext({
          agentId: 'agent-a',
          messageId: 'msg_assistant_a',
          topicId: 'topic-a',
        }),
      );

      expect(result.success).toBe(false);
      expect(result.content).toContain("requires this conversation's message cache");
      expect(result.content).toContain('Use a public image.url');
      expect(mockSearch).not.toHaveBeenCalled();
    });

    it('should return error when response has errorDetail', async () => {
      mockSearch.mockResolvedValue({
        costTime: 0,
        errorDetail: 'Failed to search: 500 Internal Server Error',
        query: 'test query',
        resultNumbers: 0,
        results: [],
      });

      const result = await webBrowsing.invoke(
        WebBrowsingApiName.search,
        { query: 'test query' },
        createContext(),
      );

      expect(result.success).toBe(false);
      expect(result.error?.type).toBe('PluginServerError');
      expect(result.error?.message).toBe('Failed to search: 500 Internal Server Error');
    });

    it('should handle SearXNG not configured via errorDetail', async () => {
      mockSearch.mockResolvedValue({
        costTime: 0,
        errorDetail: SEARCH_SEARXNG_NOT_CONFIG,
        query: 'test query',
        resultNumbers: 0,
        results: [],
      });

      const result = await webBrowsing.invoke(
        WebBrowsingApiName.search,
        { query: 'test query' },
        createContext(),
      );

      expect(result.success).toBe(false);
      expect(result.error?.type).toBe('PluginSettingsInvalid');
      expect(result.error?.body?.provider).toBe('searxng');
    });

    it('should return runtime error that returns success false', async () => {
      // When runtime catches error, it returns success: false with error message
      mockSearch.mockRejectedValue(new Error('Internal error'));

      const result = await webBrowsing.invoke(
        WebBrowsingApiName.search,
        { query: 'test query' },
        createContext(),
      );

      expect(result.success).toBe(false);
      // Runtime catches and returns error object, executor treats it as generic error
      expect(result.error?.type).toBe('PluginServerError');
    });
  });

  describe('crawlSinglePage', () => {
    it('links an unchanged page to the active agent and topic only on the first window', async () => {
      const url = 'https://example.com/guide';
      const ctx = createContext({ agentId: 'agent', topicId: 'topic' });
      mockCrawlPages.mockResolvedValue({
        results: [{ data: { content: 'one\ntwo', title: 'Guide', url } }],
      });
      vi.mocked(webBrowsingService.upsertCrawledDocument).mockResolvedValue({
        id: 'doc',
        status: 'unchanged',
      });

      await webBrowsing.invoke(WebBrowsingApiName.crawlSinglePage, { url }, ctx);
      await webBrowsing.invoke(WebBrowsingApiName.crawlSinglePage, { offset: 2, url }, ctx);

      expect(webBrowsingService.upsertCrawledDocument).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ topicId: 'topic', url }),
      );
      expect(agentDocumentService.associateDocument).toHaveBeenCalledExactlyOnceWith({
        agentId: 'agent',
        documentId: 'doc',
      });
    });

    it('should call crawlMultiPages with single URL', async () => {
      const mockResponse = {
        results: [
          { data: { title: 'Test Page', content: 'Test content', url: 'https://example.com' } },
        ],
      };
      mockCrawlPages.mockResolvedValue(mockResponse);

      const result = await webBrowsing.invoke(
        WebBrowsingApiName.crawlSinglePage,
        { url: 'https://example.com' },
        createContext(),
      );

      expect(result.success).toBe(true);
      expect(mockCrawlPages).toHaveBeenCalledWith({ urls: ['https://example.com'] });
    });

    it('supports offset paging and marks all-failed crawls as errors while preserving state', async () => {
      mockCrawlPages.mockResolvedValue({
        results: [
          {
            data: {
              content: 'line 1\nline 2\nline 3',
              title: 'Paged',
              url: 'https://example.com/paged',
            },
          },
        ],
      });

      const paged = await webBrowsing.invoke(
        WebBrowsingApiName.crawlSinglePage,
        { offset: 2, url: 'https://example.com/paged' },
        createContext(),
      );
      expect(paged.success).toBe(true);
      expect(paged.content).toContain('line 2');
      expect(paged.content).not.toContain('line 1');

      const blockedState = {
        results: [
          {
            crawler: 'jina',
            data: {
              content: 'Blocked by CAPTCHA',
              errorMessage: 'CAPTCHA required',
              errorType: 'BlockedPageError',
            },
            originalUrl: 'https://blocked.example.com',
          },
        ],
      };
      mockCrawlPages.mockResolvedValue(blockedState);

      const failed = await webBrowsing.invoke(
        WebBrowsingApiName.crawlSinglePage,
        { url: 'https://blocked.example.com' },
        createContext(),
      );
      expect(failed.success).toBe(false);
      expect(failed.error?.type).toBe('BlockedPageError');
      expect(failed.state).toEqual(blockedState);
      expect(failed.content).toContain('Blocked by CAPTCHA');
    });
  });

  describe('crawlMultiPages', () => {
    it('should return crawl results on success', async () => {
      const mockResponse = {
        results: [
          { data: { title: 'Page 1', content: 'Content 1', url: 'https://example1.com' } },
          { data: { title: 'Page 2', content: 'Content 2', url: 'https://example2.com' } },
        ],
        savedDocuments: [],
      };
      mockCrawlPages.mockResolvedValue(mockResponse);

      const result = await webBrowsing.invoke(
        WebBrowsingApiName.crawlMultiPages,
        { urls: ['https://example1.com', 'https://example2.com'] },
        createContext(),
      );

      expect(result.success).toBe(true);
      expect(result.content).toBeDefined();
      expect(result.state).toEqual(mockResponse);
    });

    it('should return stop when signal is aborted', async () => {
      const abortController = new AbortController();
      abortController.abort();

      const result = await webBrowsing.invoke(
        WebBrowsingApiName.crawlMultiPages,
        { urls: ['https://example.com'] },
        createContext({ signal: abortController.signal }),
      );

      expect(result.success).toBe(false);
      expect(result.stop).toBe(true);
    });

    it('should handle crawl errors', async () => {
      mockCrawlPages.mockRejectedValue(new Error('Crawl failed'));

      const result = await webBrowsing.invoke(
        WebBrowsingApiName.crawlMultiPages,
        { urls: ['https://example.com'] },
        createContext(),
      );

      expect(result.success).toBe(false);
      expect(result.error?.type).toBe('PluginServerError');
      expect(result.error?.message).toBe('Crawl failed');
    });

    it('should handle abort error in catch block via DOMException', async () => {
      // DOMException AbortError goes to catch block
      const abortError = new DOMException('The user aborted a request.', 'AbortError');
      mockCrawlPages.mockRejectedValue(abortError);

      const result = await webBrowsing.invoke(
        WebBrowsingApiName.crawlMultiPages,
        { urls: ['https://example.com'] },
        createContext(),
      );

      expect(result.success).toBe(false);
      expect(result.stop).toBe(true);
    });

    it('should handle abort error via message contains abort text', async () => {
      // Error with abort message goes to catch block
      const abortError = new Error('The user aborted a request.');
      mockCrawlPages.mockRejectedValue(abortError);

      const result = await webBrowsing.invoke(
        WebBrowsingApiName.crawlMultiPages,
        { urls: ['https://example.com'] },
        createContext(),
      );

      expect(result.success).toBe(false);
      expect(result.stop).toBe(true);
    });

    it('should handle error items in crawl results', async () => {
      // crawlPages always nests the per-url outcome under `data` — success and
      // failure alike (see CrawlUniformResult)
      const mockResponse = {
        results: [
          {
            crawler: 'naive',
            data: { title: 'Page 1', content: 'Content 1', url: 'https://example1.com' },
            originalUrl: 'https://example1.com',
          },
          {
            crawler: 'naive',
            data: {
              content: 'Fail to crawl the page.',
              errorMessage: 'Failed to crawl',
              errorType: 'NetworkConnectionError',
            },
            originalUrl: 'https://invalid.com',
          },
        ],
      };
      mockCrawlPages.mockResolvedValue(mockResponse);

      const result = await webBrowsing.invoke(
        WebBrowsingApiName.crawlMultiPages,
        { urls: ['https://example1.com', 'https://invalid.com'] },
        createContext(),
      );

      expect(result.success).toBe(true);
      // the failing url has to survive into the model-facing XML, otherwise the
      // model cannot tell which of the crawled pages to give up on
      expect(result.content).toContain('<page url="https://example1.com"');
      expect(result.content).toContain(
        '<error errorType="NetworkConnectionError" errorMessage="Failed to crawl" url="https://invalid.com">',
      );
    });
  });

  describe('invoke', () => {
    it('should return error for unknown API', async () => {
      const result = await webBrowsing.invoke('unknownApi', {}, createContext());

      expect(result.success).toBe(false);
      expect(result.error?.type).toBe('ApiNotFound');
      expect(result.error?.message).toBe('Unknown API: unknownApi');
    });
  });
});

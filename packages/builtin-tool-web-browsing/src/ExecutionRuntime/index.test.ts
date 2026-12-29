import { EMPTY_SEARCH_RESULTS_PROMPT } from '@lobechat/prompts';
import { describe, expect, it, vi } from 'vitest';

import {
  CRAWL_SAVE_MAX_CHARS,
  type WebBrowsingDocumentService,
  WebBrowsingExecutionRuntime,
} from './index';

describe('WebBrowsingExecutionRuntime', () => {
  describe('search', () => {
    it('should return success with search results', async () => {
      const mockSearchService = {
        crawlPages: vi.fn(),
        webSearch: vi.fn().mockResolvedValue({
          costTime: 100,
          query: 'test',
          resultNumbers: 1,
          results: [
            {
              content: 'Test content',
              engines: ['google'],
              parsedUrl: 'example.com',
              score: 1,
              title: 'Test',
              url: 'https://example.com',
            },
          ],
        }),
      };

      const runtime = new WebBrowsingExecutionRuntime({ searchService: mockSearchService });
      const result = await runtime.search({ query: 'test' });

      expect(result.success).toBe(true);
      expect(result.content).toContain('searchResults');
      expect(result.content).toContain('Test');
    });

    it('rejects hallucinated parameter names like timeSearchRange instead of silently dropping them', async () => {
      const mockSearchService = { crawlPages: vi.fn(), webSearch: vi.fn() };
      const runtime = new WebBrowsingExecutionRuntime({ searchService: mockSearchService });

      const result = await runtime.search({
        query: 'river depth records',
        timeSearchRange: 'week',
      } as any);

      expect(result.success).toBe(false);
      expect(mockSearchService.webSearch).not.toHaveBeenCalled();
      expect(result.error).toMatchObject({ kind: 'stop', type: 'InvalidArguments' });
      expect(result.content).toContain('timeSearchRange');
      expect(result.content).toContain('searchTimeRange');
    });

    it('rejects empty query or unsupported searchTimeRange values', async () => {
      const mockSearchService = { crawlPages: vi.fn(), webSearch: vi.fn() };
      const runtime = new WebBrowsingExecutionRuntime({ searchService: mockSearchService });

      const empty = await runtime.search({ query: '   ' });
      expect(empty.success).toBe(false);
      expect(empty.error).toMatchObject({ kind: 'stop', type: 'InvalidArguments' });

      const badRange = await runtime.search({ query: 'river', searchTimeRange: 'hour' });
      expect(badRange.success).toBe(false);
      expect(badRange.error).toMatchObject({ kind: 'stop', type: 'InvalidArguments' });
      expect(mockSearchService.webSearch).not.toHaveBeenCalled();
    });

    it('should return success: false when response has errorDetail', async () => {
      const mockSearchService = {
        crawlPages: vi.fn(),
        webSearch: vi.fn().mockResolvedValue({
          costTime: 0,
          errorDetail: 'Failed to search: 500 Internal Server Error',
          query: 'test',
          resultNumbers: 0,
          results: [],
        }),
      };

      const runtime = new WebBrowsingExecutionRuntime({ searchService: mockSearchService });
      const result = await runtime.search({ query: 'test' });

      expect(result.success).toBe(false);
      expect(result.content).toBe('Failed to search: 500 Internal Server Error');
      expect(result.error).toEqual({ message: 'Failed to search: 500 Internal Server Error' });
    });

    it('should return success: true with empty results when no errorDetail', async () => {
      const mockSearchService = {
        crawlPages: vi.fn(),
        webSearch: vi.fn().mockResolvedValue({
          costTime: 50,
          query: 'test',
          resultNumbers: 0,
          results: [],
        }),
      };

      const runtime = new WebBrowsingExecutionRuntime({ searchService: mockSearchService });
      const result = await runtime.search({ query: 'test' });

      expect(result.success).toBe(true);
      expect(result.content).toBe(EMPTY_SEARCH_RESULTS_PROMPT);
      expect(result.content).toContain('do not resend the same query');
    });

    it('should return success: false when webSearch throws', async () => {
      const mockSearchService = {
        crawlPages: vi.fn(),
        webSearch: vi.fn().mockRejectedValue(new Error('Network error')),
      };

      const runtime = new WebBrowsingExecutionRuntime({ searchService: mockSearchService });
      const result = await runtime.search({ query: 'test' });

      expect(result.success).toBe(false);
      expect(result.content).toBe('Network error');
    });
  });

  describe('crawlSinglePage & crawlMultiPages', () => {
    const longPage = Array.from({ length: 5000 }, (_, i) => `paragraph ${i + 1}`).join('\n');
    const createSearchService = () => ({
      crawlPages: vi.fn().mockResolvedValue({
        results: [
          {
            data: { content: longPage, title: 'Long', url: 'https://example.com/long' },
            originalUrl: 'https://example.com/long',
          },
        ],
      }),
      webSearch: vi.fn(),
    });

    it('should return a failed result the model can relay when the crawl is refused', async () => {
      const mockSearchService = {
        crawlPages: vi.fn().mockRejectedValue(new Error('Not enough credits to read web pages.')),
        webSearch: vi.fn(),
      };

      const runtime = new WebBrowsingExecutionRuntime({ searchService: mockSearchService });
      const result = await runtime.crawlSinglePage({ url: 'https://example.com/' });

      expect(result.success).toBe(false);
      expect(result.content).toBe('Not enough credits to read web pages.');
    });

    it('should rethrow a user abort so the caller can stop the step', async () => {
      const mockSearchService = {
        crawlPages: vi.fn().mockRejectedValue(new DOMException('Aborted', 'AbortError')),
        webSearch: vi.fn(),
      };

      const runtime = new WebBrowsingExecutionRuntime({ searchService: mockSearchService });

      await expect(runtime.crawlSinglePage({ url: 'https://example.com/' })).rejects.toThrow(
        'Aborted',
      );
    });

    it('should keep the failing url and guidance visible for partial error items while succeeding overall', async () => {
      const mockSearchService = {
        crawlPages: vi.fn().mockResolvedValue({
          results: [
            {
              crawler: 'naive',
              data: {
                content: 'x'.repeat(20),
                contentType: 'text',
                title: 'OK page',
                url: 'https://ok.example.com/',
              },
              originalUrl: 'https://ok.example.com/',
            },
            {
              crawler: 'search1api',
              data: {
                content:
                  'Dead link: the server confirmed this page does not exist (HTTP 404). Do not retry this URL.',
                errorMessage: 'Not Found',
                errorType: 'PageNotFoundError',
                retryable: false,
              },
              originalUrl: 'https://raw.githubusercontent.com/foo/bar/main/env.release',
            },
          ],
        }),
        webSearch: vi.fn(),
      };

      const runtime = new WebBrowsingExecutionRuntime({ searchService: mockSearchService });
      const result = await runtime.crawlMultiPages({
        urls: [
          'https://ok.example.com/',
          'https://raw.githubusercontent.com/foo/bar/main/env.release',
        ],
      });

      expect(result.success).toBe(true);
      expect(result.content).toContain('<page url="https://ok.example.com/" title="OK page"');
      expect(result.content).toContain(
        '<error errorType="PageNotFoundError" errorMessage="Not Found" url="https://raw.githubusercontent.com/foo/bar/main/env.release">Dead link: the server confirmed this page does not exist (HTTP 404). Do not retry this URL.</error>',
      );
    });

    it('compacts decorative images and repeated links only in the model window', async () => {
      const url = 'https://example.com/guide';
      const link = 'https://example.com/author';
      const content = [
        `[![UK](https://cdn.example/flag.svg) Alex](${link})`,
        `![UK](https://cdn.example/flag.svg) [Alex again](${link})`,
        '![Chart](https://example.com/chart.png)',
        '![Same chart](https://example.com/chart.png)',
        '```md\n![UK](https://cdn.example/flag.svg)\n![UK](https://cdn.example/flag.svg)\n```',
      ].join('\n');
      const response = { results: [{ data: { content, title: 'Guide', url }, originalUrl: url }] };
      const createDocument = vi.fn().mockResolvedValue({ id: 'doc' });
      const service = createSearchService();
      service.crawlPages.mockResolvedValue(response);
      const runtime = new WebBrowsingExecutionRuntime({
        documentService: { createDocument },
        searchService: service,
      });
      const result = await runtime.crawlSinglePage({ url });

      expect(result.content).toContain(`[UK Alex](${link})\nUK Alex again`);
      expect(result.content).toContain('![Chart](https://example.com/chart.png)\nSame chart');
      expect(result.content).toContain(content.split('\n').slice(4).join('\n'));
      expect(result.state).toEqual(response);
      expect(createDocument).toHaveBeenCalledWith(expect.objectContaining({ content }));
      const next = await runtime.crawlSinglePage({ offset: 2, url });
      expect(next.content).toContain(`[Alex again](${link})`);
      const inCode = await runtime.crawlSinglePage({ offset: 6, url });
      expect(inCode.content).toContain(content.split('\n').slice(5).join('\n'));
    });

    it('leaves markdown-like strings inside JSON unchanged', async () => {
      const url = 'https://example.com/data';
      const content = JSON.stringify(['[A](https://example.com)', '[B](https://example.com)']);
      const service = createSearchService();
      service.crawlPages.mockResolvedValue({
        results: [{ data: { content, contentType: 'json', url }, originalUrl: url }],
      });
      const runtime = new WebBrowsingExecutionRuntime({ searchService: service });

      expect((await runtime.crawlSinglePage({ url })).content).toContain(content);
    });

    it('pages a long crawled page through crawlSinglePage with offset without needing agent_documents', async () => {
      const createDocument = vi.fn().mockResolvedValue({ id: 'docs-1' });
      const runtime = new WebBrowsingExecutionRuntime({
        documentService: { createDocument },
        searchService: createSearchService() as any,
      });

      const firstWindow = await runtime.crawlSinglePage({ url: 'https://example.com/long' });

      expect(createDocument).toHaveBeenCalledTimes(1);
      expect(firstWindow.content).not.toContain('paragraph 5000');
      const match = firstWindow.content.match(
        /\[Showing lines 1-(\d+) of 5000 lines, \d+ characters\. To continue, call crawlSinglePage with url="https:\/\/example\.com\/long" and offset=(\d+)\.\]/,
      );
      expect(match).not.toBeNull();

      const nextOffset = Number(match![2]);
      const secondWindow = await runtime.crawlSinglePage({
        offset: nextOffset,
        url: 'https://example.com/long',
      });

      // Paging with offset > 1 must not re-save/snapshot the document.
      expect(createDocument).toHaveBeenCalledTimes(1);
      expect(secondWindow.success).toBe(true);
      expect(secondWindow.content).toContain(`paragraph ${nextOffset}`);
      expect(secondWindow.content).not.toContain('\nparagraph 1\n');
    });

    it('still points to crawlSinglePage with offset when no documentService is configured', async () => {
      const runtime = new WebBrowsingExecutionRuntime({
        searchService: createSearchService() as any,
      });

      const result = await runtime.crawlMultiPages({ urls: ['https://example.com/long'] });

      expect(result.content).toMatch(
        /To continue, call crawlSinglePage with url="https:\/\/example\.com\/long" and offset=\d+\./,
      );
    });

    it('divides the window budget across crawlMultiPages items so later pages are not cut off', async () => {
      const runtime = new WebBrowsingExecutionRuntime({
        searchService: {
          crawlPages: vi.fn().mockResolvedValue({
            results: [
              {
                data: { content: longPage, title: 'Page A', url: 'https://example.com/a' },
                originalUrl: 'https://example.com/a',
              },
              {
                data: { content: longPage, title: 'Page B', url: 'https://example.com/b' },
                originalUrl: 'https://example.com/b',
              },
            ],
          }),
          webSearch: vi.fn(),
        } as any,
      });

      const result = await runtime.crawlMultiPages({
        urls: ['https://example.com/a', 'https://example.com/b'],
      });

      expect(result.success).toBe(true);
      expect(result.content).toContain('url="https://example.com/a"');
      expect(result.content).toContain('url="https://example.com/b"');
      expect(result.content).toContain(
        'call crawlSinglePage with url="https://example.com/a" and offset=',
      );
      expect(result.content).toContain(
        'call crawlSinglePage with url="https://example.com/b" and offset=',
      );
    });

    it('retries a cut line only when it fits the larger single-page window', async () => {
      const urls = ['https://example.com/a', 'https://example.com/b'];
      const results = urls.map((url, index) => ({
        data: { content: `header\n${'x'.repeat(index === 0 ? 15_000 : 25_001)}\ntail`, url },
        originalUrl: url,
      }));
      const runtime = new WebBrowsingExecutionRuntime({
        searchService: {
          crawlPages: vi.fn().mockResolvedValue({ results }),
          webSearch: vi.fn(),
        },
      });

      const result = await runtime.crawlMultiPages({ urls });

      expect(result.content).toContain(`call crawlSinglePage with url="${urls[0]}" and offset=2.`);
      expect(result.content).toContain(`call crawlSinglePage with url="${urls[1]}" and offset=3.`);
    });

    it('rejects oversized batches before crawling and fits all 12 allowed pages in one result', async () => {
      const urls = Array.from({ length: 12 }, (_, i) => `https://example.com/${i}`);
      const searchService = createSearchService();
      searchService.crawlPages.mockResolvedValue({
        results: urls.map((url) => ({
          data: { content: 'a'.repeat(3000), url },
          originalUrl: url,
        })),
      });
      const runtime = new WebBrowsingExecutionRuntime({ searchService });

      const tooMany = await runtime.crawlMultiPages({ urls: [...urls, 'https://example.com/13'] });
      expect(tooMany.error).toMatchObject({ type: 'InvalidArguments' });
      expect(searchService.crawlPages).not.toHaveBeenCalled();

      const batch = await runtime.crawlMultiPages({ urls });
      expect(batch.success).toBe(true);
      expect(batch.content.length).toBeLessThanOrEqual(25_000);
      for (const url of urls) expect(batch.content).toContain(`url="${url}" and offset=1`);
    });

    it('budgets escaped XML without skipping a line that fits in a fresh window', async () => {
      const url = 'https://example.com/escaped';
      const content = `${'&'.repeat(4000)}\n${'<'.repeat(3000)}\ntail`;
      const searchService = createSearchService();
      searchService.crawlPages.mockResolvedValue({ results: [{ data: { content, url } }] });
      const runtime = new WebBrowsingExecutionRuntime({ searchService });

      const first = await runtime.crawlSinglePage({ url });
      expect(first.content.length).toBeLessThanOrEqual(25_000);
      expect(first.content).toContain('&amp;'.repeat(4000));
      expect(first.content).toContain('offset=2');
      const rest = await runtime.crawlSinglePage({ offset: 2, url });
      expect(rest.content).toContain(`${'&lt;'.repeat(3000)}\ntail`);
      expect(rest.content).not.toContain('offset=');
    });

    it('bounds untrusted metadata, errors and escaping without looping on an unpageable line', async () => {
      const urls = ['https://example.com/a', 'https://example.com/b'];
      const huge = '&'.repeat(25_000);
      const searchService = createSearchService();
      const results = [
        { data: { content: `${huge}\ntail`, description: huge, title: huge, url: urls[0] } },
        {
          data: { content: huge, errorMessage: `Timeout ${huge}`, errorType: 'TimeoutError' },
          originalUrl: urls[1],
        },
      ];
      searchService.crawlPages.mockResolvedValue({ results });
      const runtime = new WebBrowsingExecutionRuntime({ searchService });

      const result = await runtime.crawlMultiPages({ urls });
      expect(result.content.length).toBeLessThanOrEqual(25_000);
      expect(result.content).toContain(`url="${urls[0]}" and offset=2`);
      expect(result.content).toContain('errorMessage="Timeout');
      expect(result.content).toContain(`url="${urls[1]}"`);
      expect(result.content).toContain('</crawlResults>\n<guidance>');
      expect(result.state).toEqual({ results });
    });

    it('recovers a cut first line via offset=1 without re-saving that page', async () => {
      const urls = ['https://example.com/a', 'https://example.com/b'];
      const content = 'x'.repeat(15_000);
      const results = urls.map((url) => ({ data: { content, url }, originalUrl: url }));
      const searchService = createSearchService();
      searchService.crawlPages
        .mockResolvedValueOnce({ results })
        .mockResolvedValueOnce({ results: [results[0]] });
      const createDocument = vi.fn().mockResolvedValue({ id: 'doc' });
      const runtime = new WebBrowsingExecutionRuntime({
        documentService: { createDocument },
        searchService,
      });

      const first = await runtime.crawlMultiPages({ urls });
      expect(first.content).toContain(`url="${urls[0]}" and offset=1`);
      const rest = await runtime.crawlSinglePage({ offset: 1, url: urls[0] });
      expect(rest.content).toContain(content);
      expect(createDocument).toHaveBeenCalledTimes(2);
    });

    it('only reports omitted lines when single-page reads are unavailable', async () => {
      const runtime = new WebBrowsingExecutionRuntime({
        canCrawlSinglePage: false,
        searchService: createSearchService(),
      });
      const result = await runtime.crawlMultiPages({ urls: ['https://example.com/long'] });
      expect(result.content).toContain('were left out');
      expect(result.content).not.toContain('crawlSinglePage');
    });

    it('rejects invalid offset or unknown crawl arguments', async () => {
      const searchService = createSearchService();
      const runtime = new WebBrowsingExecutionRuntime({ searchService: searchService as any });

      const zeroOffset = await runtime.crawlSinglePage({
        offset: 0,
        url: 'https://example.com/long',
      });
      expect(zeroOffset.success).toBe(false);
      expect(zeroOffset.error).toMatchObject({ kind: 'stop', type: 'InvalidArguments' });

      const extraKey = await runtime.crawlSinglePage({
        maxChars: 5000,
        url: 'https://example.com/long',
      } as any);
      expect(extraKey.success).toBe(false);
      expect(extraKey.error).toMatchObject({ kind: 'stop', type: 'InvalidArguments' });
      expect(searchService.crawlPages).not.toHaveBeenCalled();
    });

    it('returns an oversized crawl result without saving it as a document while keeping offset paging', async () => {
      // A 13 MB JS bundle served from a CDN was snapshotted into a document on the
      // main thread and kept the event loop busy until the liveness probe killed the pod.
      const hugeBody = 'const a = 1;\n'.repeat(100_000);
      const createDocument = vi.fn().mockResolvedValue({ id: 'docs-1' });
      const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const runtime = new WebBrowsingExecutionRuntime({
        documentService: { createDocument },
        searchService: {
          crawlPages: vi.fn().mockResolvedValue({
            results: [
              {
                data: { content: hugeBody, title: 'Bundle', url: 'https://example.com/index.js' },
                originalUrl: 'https://example.com/index.js',
              },
            ],
          }),
          webSearch: vi.fn(),
        } as any,
      });

      try {
        const result = await runtime.crawlMultiPages({ urls: ['https://example.com/index.js'] });

        expect(createDocument).not.toHaveBeenCalled();
        expect(result.success).toBe(true);
        expect(result.content).toContain('const a = 1;');
        expect(result.content).toContain(
          'call crawlSinglePage with url="https://example.com/index.js" and offset=',
        );
      } finally {
        consoleWarn.mockRestore();
      }
    });

    describe('save size limit', () => {
      const docsPage = (chars: number) => {
        const section = (i: number) =>
          `## Section ${i}\n\nRun \`claude mcp add\` to register a [server](https://example.com/${i}).\n\n`;
        let page = '';
        for (let i = 0; page.length < chars; i++) page += section(i);
        return page.slice(0, chars);
      };
      const crawlRuntime = (
        content: string,
        createDocument?: WebBrowsingDocumentService['createDocument'],
      ) =>
        new WebBrowsingExecutionRuntime({
          ...(createDocument && { documentService: { createDocument } }),
          searchService: {
            crawlPages: vi.fn().mockResolvedValue({
              results: [
                {
                  data: { content, title: 'Docs', url: 'https://example.com/docs' },
                  originalUrl: 'https://example.com/docs',
                },
              ],
            }),
            webSearch: vi.fn(),
          } as any,
        });

      it('does not save a 730,000-character docs page but returns it to the model unchanged', async () => {
        const page = docsPage(730_000);
        const createDocument = vi.fn().mockResolvedValue({ id: 'docs-1' });
        const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});

        try {
          const result = await crawlRuntime(page, createDocument).crawlMultiPages({
            urls: ['https://example.com/docs'],
          });
          const unsaved = await crawlRuntime(page).crawlMultiPages({
            urls: ['https://example.com/docs'],
          });

          expect(createDocument).not.toHaveBeenCalled();
          expect(consoleWarn).toHaveBeenCalledWith(
            expect.stringContaining(`exceeds the ${CRAWL_SAVE_MAX_CHARS} limit`),
          );
          expect(result.success).toBe(true);
          expect(result.content).toBe(unsaved.content);
          expect(result.content).toContain('## Section 0');
        } finally {
          consoleWarn.mockRestore();
        }
      });

      it('still saves a page right at the limit', async () => {
        const createDocument = vi.fn().mockResolvedValue({ id: 'docs-1' });

        const result = await crawlRuntime(
          docsPage(CRAWL_SAVE_MAX_CHARS),
          createDocument,
        ).crawlMultiPages({ urls: ['https://example.com/docs'] });

        expect(createDocument).toHaveBeenCalledTimes(1);
        expect(result.content).toContain(
          'call crawlSinglePage with url="https://example.com/docs" and offset=',
        );
      });
    });

    it('logs a save failure by its driver cause instead of the query parameters', async () => {
      const queryError = new Error(
        `Failed query: insert into "documents" ...\nparams: ${'page body '.repeat(10_000)}`,
        {
          cause: Object.assign(new Error('unsupported Unicode escape sequence'), { code: '22P05' }),
        },
      );
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      const runtime = new WebBrowsingExecutionRuntime({
        documentService: {
          createDocument: vi.fn().mockRejectedValue(queryError),
        },
        searchService: createSearchService() as any,
      });

      try {
        const result = await runtime.crawlMultiPages({ urls: ['https://example.com/long'] });

        expect(result.success).toBe(true);
        expect(consoleError).toHaveBeenCalledTimes(1);
        const logged = consoleError.mock.calls[0].map(String).join(' ');
        expect(logged).toContain('22P05 unsupported Unicode escape sequence');
        expect(logged).toContain('https://example.com/long');
        expect(logged).not.toContain('page body');
      } finally {
        consoleError.mockRestore();
      }
    });

    it('appends browser escalation guidance once for multiple failures, marks success: false with stop kind, and never mutates state', async () => {
      const response = {
        results: [
          {
            crawler: 'browserless',
            data: {
              content: 'Fail to crawl the page. Error type: TimeoutError, error message: timed out',
              errorMessage: 'timed out',
              errorType: 'TimeoutError',
            },
            originalUrl: 'https://blocked1.example.com',
          },
          {
            crawler: 'browserless',
            data: {
              content: 'Fail to crawl the page. Error type: CrawlError, error message: 403',
              errorMessage: '403',
              errorType: 'CrawlError',
            },
            originalUrl: 'https://blocked2.example.com',
          },
        ],
      };
      const runtime = new WebBrowsingExecutionRuntime({
        canUseBrowserSkill: true,
        searchService: { crawlPages: vi.fn().mockResolvedValue(response), webSearch: vi.fn() },
      });

      const result = await runtime.crawlMultiPages({
        urls: ['https://blocked1.example.com', 'https://blocked2.example.com'],
      });

      expect(result.success).toBe(false);
      expect(result.error).toEqual({
        kind: 'stop',
        message: 'timed out',
        type: 'TimeoutError',
      });
      expect(result.content.match(/<guidance>/g)).toHaveLength(1);
      expect(result.content).toContain('activate the `agent-browser` skill');
      // Portal UI reads raw `state.results[i].data.content` and must never see model guidance.
      expect(response.results[0].data.content).not.toContain('agent-browser');
      expect(response.results[1].data.content).not.toContain('agent-browser');
    });

    it('marks anti-bot BlockedPageError as a failed tool outcome (success: false) while keeping guidance and state', async () => {
      const documentService = { createDocument: vi.fn() };
      const runtime = new WebBrowsingExecutionRuntime({
        canUseBrowserSkill: true,
        documentService,
        searchService: {
          crawlPages: vi.fn().mockResolvedValue({
            results: [
              {
                crawler: 'jina',
                data: {
                  content:
                    'Blocked by anti-bot verification: the site answered with a challenge page instead of its content, so nothing was read. Crawling this URL again will meet the same wall.',
                  errorMessage: 'The site served an anti-bot verification page',
                  errorType: 'BlockedPageError',
                  retryable: false,
                },
                originalUrl: 'https://blocked.example.com',
              },
            ],
          }),
          webSearch: vi.fn(),
        },
      });

      const result = await runtime.crawlMultiPages({ urls: ['https://blocked.example.com'] });

      expect(result.success).toBe(false);
      expect(result.error).toEqual({
        kind: 'stop',
        message: 'The site served an anti-bot verification page',
        type: 'BlockedPageError',
      });
      expect(result.state).toBeDefined();
      expect(result.content).toContain('Blocked by anti-bot verification');
      expect(result.content).toContain('activate the `agent-browser` skill');
      expect(documentService.createDocument).not.toHaveBeenCalled();
    });

    it('omits agent-browser guidance when canUseBrowserSkill is false', async () => {
      const runtime = new WebBrowsingExecutionRuntime({
        canUseBrowserSkill: false,
        searchService: {
          crawlPages: vi.fn().mockResolvedValue({
            results: [
              {
                crawler: 'browserless',
                data: {
                  content:
                    'Fail to crawl the page. Error type: TimeoutError, error message: timeout',
                  errorMessage: 'timeout',
                  errorType: 'TimeoutError',
                },
                originalUrl: 'https://blocked.example.com',
              },
            ],
          }),
          webSearch: vi.fn(),
        },
      });

      const result = await runtime.crawlMultiPages({ urls: ['https://blocked.example.com'] });

      expect(result.success).toBe(false);
      expect(result.content).toContain('<guidance>');
      expect(result.content).not.toContain('agent-browser');
      expect(result.content).toContain('no browser fallback is available');
    });

    it('does not append escalation guidance for non-retryable 404 or non-existent domain DNS errors', async () => {
      const runtime = new WebBrowsingExecutionRuntime({
        canUseBrowserSkill: true,
        searchService: {
          crawlPages: vi.fn().mockResolvedValue({
            results: [
              {
                crawler: 'naive',
                data: {
                  content: 'Dead link (HTTP 404)',
                  errorMessage: 'Not Found',
                  errorType: 'PageNotFoundError',
                  retryable: false,
                },
                originalUrl: 'https://example.com/missing',
              },
              {
                crawler: 'naive',
                data: {
                  content:
                    'Fail to crawl the page. Error type: NetworkConnectionError, error message: getaddrinfo ENOTFOUND nope.invalid',
                  errorMessage: 'getaddrinfo ENOTFOUND nope.invalid',
                  errorType: 'NetworkConnectionError',
                },
                originalUrl: 'https://nope.invalid/',
              },
              {
                crawler: 'search1api',
                data: {
                  content:
                    'Fail to crawl the page. Error type: HTTPStatusError, error message: Failed to crawl URL: Domain does not exist: www.nope.invalid (DNS NXDOMAIN)',
                  errorMessage:
                    'Failed to crawl URL: Domain does not exist: www.nope.invalid (DNS NXDOMAIN)',
                  errorType: 'HTTPStatusError',
                },
                originalUrl: 'https://www.nope.invalid/',
              },
            ],
          }),
          webSearch: vi.fn(),
        },
      });

      const result = await runtime.crawlMultiPages({
        urls: ['https://example.com/missing', 'https://nope.invalid/'],
      });

      expect(result.success).toBe(false);
      expect(result.content).not.toContain('<guidance>');
      expect(result.content).not.toContain('agent-browser');
    });
  });
});

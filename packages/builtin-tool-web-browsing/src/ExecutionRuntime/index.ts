import { crawlResultsPrompt, searchResultsPrompt } from '@lobechat/prompts';
import { appendTextWindowNotice, sliceTextWindow } from '@lobechat/prompts/textWindow';
import type {
  BuiltinServerRuntimeOutput,
  CrawlErrorResult,
  CrawlMultiPagesQuery,
  CrawlSinglePageQuery,
  SearchContent,
  SearchQuery,
  SearchServiceImpl,
} from '@lobechat/types';
import type { CrawlSuccessResult } from '@lobechat/web-crawler';

import {
  CRAWL_CONTENT_LIMITED_COUNT,
  CRAWL_SAVE_MAX_CHARS,
  SEARCH_ITEM_LIMITED_COUNT,
} from '../const';
import { compactWebMarkdown } from './compactWebMarkdown';

export { CRAWL_SAVE_MAX_CHARS } from '../const';

const MAX_LOGGED_ERROR_LENGTH = 500;
const MIN_MULTI_PAGE_WINDOW_CHARS = 2000;

const ALLOWED_SEARCH_KEYS = new Set([
  'query',
  'searchCategories',
  'searchEngines',
  'searchTimeRange',
]);
const VALID_SEARCH_TIME_RANGES = new Set(['anytime', 'day', 'week', 'month', 'year']);
const ALLOWED_CRAWL_SINGLE_KEYS = new Set(['offset', 'url']);
const ALLOWED_CRAWL_MULTI_KEYS = new Set(['urls']);

const invalidArgumentsOutput = (message: string): BuiltinServerRuntimeOutput => ({
  content: message,
  error: { kind: 'stop', message, type: 'InvalidArguments' },
  success: false,
});

const findUnknownKeys = (args: unknown, allowed: Set<string>): string[] => {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return [];
  return Object.keys(args).filter((key) => !allowed.has(key));
};

const parseCrawlOffset = (offset: unknown): number | undefined | 'invalid' => {
  if (offset === undefined) return undefined;
  const numeric =
    typeof offset === 'number'
      ? offset
      : typeof offset === 'string' && offset.trim().length > 0
        ? Number(offset)
        : Number.NaN;
  if (!Number.isInteger(numeric) || numeric < 1) return 'invalid';
  return numeric;
};

/**
 * One-line summary of a document save failure. A Drizzle "Failed query" error
 * embeds every bound parameter (the whole page and its editor JSON) in its
 * message, so log the innermost driver cause, truncated.
 */
const describeSaveError = (error: unknown): string => {
  let current = error;
  while (current instanceof Error && current.cause !== undefined) current = current.cause;

  const code = (current as { code?: unknown } | null)?.code;
  const message = current instanceof Error ? current.message : String(current);
  const summary = typeof code === 'string' ? `${code} ${message}` : message;

  return summary.length > MAX_LOGGED_ERROR_LENGTH
    ? `${summary.slice(0, MAX_LOGGED_ERROR_LENGTH)}…`
    : summary;
};

export interface WebBrowsingDocumentService {
  /** Save the original page and link it to the topic and eligible agent. */
  createDocument: (params: {
    content: string;
    /**
     * Crawler content type from `CrawlSuccessResult`. The persistence layer
     * wraps `json` bodies in a fenced code block — the markdown snapshot
     * guard rejects raw JSON (markdown parsing would rewrite it), but fenced
     * blocks are stored byte-exact.
     */
    contentType?: 'json';
    description?: string;
    title: string;
    url: string;
  }) => Promise<{ id: string }>;
}

const NON_ESCALATABLE_ERROR_TYPES = new Set([
  'InvalidUrlError',
  'PageNotFoundError',
  'UnsupportedContentError',
]);

const NON_EXISTENT_DOMAIN_RE =
  /\b(?:ENOTFOUND|ERR_NAME_NOT_RESOLVED|EAI_NONAME|NXDOMAIN)\b|domain does not exist/i;

const isEscalatableCrawlError = (data: Record<string, any>): boolean => {
  if (!('errorMessage' in data)) return false;
  // An anti-bot wall is non-retryable for the crawler, yet it is the one failure a
  // real browser is most likely to get past.
  if (data.errorType === 'BlockedPageError') return true;
  if (data.retryable === false) return false;
  if (typeof data.errorType === 'string' && NON_ESCALATABLE_ERROR_TYPES.has(data.errorType)) {
    return false;
  }
  const detail = `${data.errorMessage ?? ''} ${data.content ?? ''}`;
  if (NON_EXISTENT_DOMAIN_RE.test(detail)) return false;
  return true;
};

const formatCrawlFailureGuidance = (canUseBrowserSkill: boolean | undefined): string => {
  if (canUseBrowserSkill === true) {
    return '<guidance>Do not keep retrying failed crawls with different queries or sources — activate the `agent-browser` skill and re-fetch with a real browser (anti-bot walls often masquerade as timeouts or generic errors).</guidance>';
  }
  if (canUseBrowserSkill === false) {
    return '<guidance>Do not keep retrying failed crawls with the same URL — no browser fallback is available in this environment; try a different source or explain the crawl failure to the user.</guidance>';
  }
  return '<guidance>Do not keep retrying failed crawls — if the `agent-browser` skill is available, activate it and re-fetch with a real browser (anti-bot walls often masquerade as timeouts or generic errors); otherwise try another source or explain the failure.</guidance>';
};

export interface WebBrowsingRuntimeOptions {
  /**
   * Whether a device-capable browser fallback (`agent-browser` skill) is available in this run.
   * When `false`, crawl-failure guidance omits `agent-browser` so the model does not hunt for
   * an unavailable skill; when `undefined`, uses conditional phrasing.
   */
  canUseBrowserSkill?: boolean;
  documentService?: WebBrowsingDocumentService;
  searchService: SearchServiceImpl;
}

export class WebBrowsingExecutionRuntime {
  private canUseBrowserSkill?: boolean;
  private documentService?: WebBrowsingDocumentService;
  private searchService: SearchServiceImpl;

  constructor(options: WebBrowsingRuntimeOptions) {
    this.searchService = options.searchService;
    this.documentService = options.documentService;
    this.canUseBrowserSkill = options.canUseBrowserSkill;
  }

  async search(
    args: SearchQuery,
    options?: { signal?: AbortSignal },
  ): Promise<BuiltinServerRuntimeOutput> {
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return invalidArgumentsOutput('search requires an object with a non-empty "query" string.');
    }

    const unknownKeys = findUnknownKeys(args, ALLOWED_SEARCH_KEYS);
    if (unknownKeys.length > 0) {
      return invalidArgumentsOutput(
        `Invalid parameter(s) for search: ${unknownKeys.join(', ')}. Allowed parameters are: query, searchCategories, searchTimeRange.`,
      );
    }

    if (typeof args.query !== 'string' || args.query.trim().length === 0) {
      return invalidArgumentsOutput('search requires a non-empty "query" string.');
    }

    if (
      args.searchTimeRange !== undefined &&
      (typeof args.searchTimeRange !== 'string' ||
        !VALID_SEARCH_TIME_RANGES.has(args.searchTimeRange))
    ) {
      return invalidArgumentsOutput(
        `Invalid "searchTimeRange": ${JSON.stringify(args.searchTimeRange)}. Allowed values are: anytime, day, week, month, year.`,
      );
    }

    try {
      const data = await this.searchService.webSearch(args, options);

      // If search failed with error detail, return as failure
      if (data.errorDetail) {
        return {
          content: data.errorDetail,
          error: { message: data.errorDetail },
          state: data,
          success: false,
        };
      }

      // add LIMITED_COUNT search results to message content
      const searchContent: SearchContent[] = data.results
        .slice(0, SEARCH_ITEM_LIMITED_COUNT)
        .map((item) => ({
          title: item.title,
          url: item.url,
          ...(item.content && { content: item.content }),
          ...(item.publishedDate && { publishedDate: item.publishedDate }),
          ...(item.imgSrc && { imgSrc: item.imgSrc }),
          ...(item.thumbnail && { thumbnail: item.thumbnail }),
        }));

      // Convert to XML format to save tokens
      const xmlContent = searchResultsPrompt(searchContent);

      return { content: xmlContent, state: data, success: true };
    } catch (e) {
      return { content: (e as Error).message, error: e, success: false };
    }
  }

  async crawlSinglePage(args: CrawlSinglePageQuery): Promise<BuiltinServerRuntimeOutput> {
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return invalidArgumentsOutput(
        'crawlSinglePage requires an object with a non-empty "url" string.',
      );
    }

    const unknownKeys = findUnknownKeys(args, ALLOWED_CRAWL_SINGLE_KEYS);
    if (unknownKeys.length > 0) {
      return invalidArgumentsOutput(
        `Invalid parameter(s) for crawlSinglePage: ${unknownKeys.join(', ')}. Allowed parameters are: url, offset.`,
      );
    }

    if (typeof args.url !== 'string' || args.url.trim().length === 0) {
      return invalidArgumentsOutput('crawlSinglePage requires a non-empty "url" string.');
    }

    const offset = parseCrawlOffset(args.offset);
    if (offset === 'invalid') {
      return invalidArgumentsOutput(
        `Invalid "offset": ${JSON.stringify(args.offset)}. "offset" must be a 1-based positive integer.`,
      );
    }

    return this.executeCrawl({ offset, urls: [args.url] });
  }

  async crawlMultiPages(args: CrawlMultiPagesQuery): Promise<BuiltinServerRuntimeOutput> {
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return invalidArgumentsOutput(
        'crawlMultiPages requires an object with a non-empty "urls" array.',
      );
    }

    const unknownKeys = findUnknownKeys(args, ALLOWED_CRAWL_MULTI_KEYS);
    if (unknownKeys.length > 0) {
      return invalidArgumentsOutput(
        `Invalid parameter(s) for crawlMultiPages: ${unknownKeys.join(', ')}. Allowed parameters are: urls.`,
      );
    }

    if (
      !Array.isArray(args.urls) ||
      args.urls.length === 0 ||
      args.urls.some((u) => typeof u !== 'string' || u.trim().length === 0)
    ) {
      return invalidArgumentsOutput(
        'crawlMultiPages requires a non-empty "urls" array of URL strings.',
      );
    }

    return this.executeCrawl({ urls: args.urls });
  }

  private async executeCrawl(params: {
    offset?: number;
    urls: string[];
  }): Promise<BuiltinServerRuntimeOutput> {
    const { offset, urls } = params;
    const response = await this.searchService.crawlPages({ urls });

    const { results } = response;
    const isPagingContinuation = offset !== undefined && offset > 1;

    // Save crawled pages on initial fetch (never on follow-up `offset > 1` slices,
    // which read the continuation of an already-fetched page).
    if (this.documentService && !isPagingContinuation) {
      await Promise.all(
        results.map(async (item) => {
          if ('errorMessage' in item.data) return;

          const pageData = item.data as CrawlSuccessResult;
          if (!pageData.content) return;

          if (pageData.content.length > CRAWL_SAVE_MAX_CHARS) {
            console.warn(
              `[WebBrowsing] Skipped saving crawl result as a document, ${pageData.content.length} characters exceeds the ${CRAWL_SAVE_MAX_CHARS} limit (${pageData.url})`,
            );
            return;
          }

          try {
            await this.documentService!.createDocument({
              content: pageData.content,
              ...(pageData.contentType === 'json' && { contentType: 'json' }),
              description: pageData.description || `Crawled from ${pageData.url}`,
              title: pageData.title || pageData.url,
              url: pageData.url,
            });
          } catch (error) {
            console.error(
              `[WebBrowsing] Failed to save crawl result to document (${pageData.url}): ${describeSaveError(error)}`,
            );
          }
        }),
      );
    }

    const successPageCount = results.filter((item) => !('errorMessage' in item.data)).length;
    const perPageMaxChars = Math.max(
      MIN_MULTI_PAGE_WINDOW_CHARS,
      Math.floor(CRAWL_CONTENT_LIMITED_COUNT / Math.max(1, successPageCount)),
    );

    const content = results.map((item) => {
      // keep the failing url attached so the model knows which page to give up on
      if ('errorMessage' in item.data)
        return { ...item.data, url: item.data.url ?? item.originalUrl };

      const pageData = item.data as CrawlSuccessResult;
      if (!pageData.content) return pageData;

      const pageUrl = pageData.url || item.originalUrl;
      const window = sliceTextWindow(pageData.content, {
        maxChars: perPageMaxChars,
        offset,
      });
      // Page the original lines so the next offset and any cut-line warning remain accurate.
      // A continuation of a fenced example may not include its opening delimiter.
      if (
        pageData.contentType !== 'json' &&
        !(isPagingContinuation && /^ {0,3}(?:```|~~~)/m.test(pageData.content))
      ) {
        window.content = compactWebMarkdown(window.content);
      }

      return {
        ...pageData,
        content: appendTextWindowNotice(window, {
          continueFrom: (line) =>
            `call crawlSinglePage with url=${JSON.stringify(pageUrl)} and offset=${line}`,
          continueMaxChars: CRAWL_CONTENT_LIMITED_COUNT,
        }),
      };
    });
    const xmlContent = crawlResultsPrompt(content as any);
    const hasEscalatableError = results.some((item) => isEscalatableCrawlError(item.data as any));
    const finalContent = hasEscalatableError
      ? `${xmlContent}\n${formatCrawlFailureGuidance(this.canUseBrowserSkill)}`
      : xmlContent;

    const allFailed = results.length > 0 && results.every((item) => 'errorMessage' in item.data);
    if (allFailed) {
      const firstError = results[0].data as CrawlErrorResult;
      return {
        content: finalContent,
        error: {
          // `kind: 'stop'` prevents the outer transport retry classifier from
          // matching words like "timeout" and re-running a slow crawl 3 times.
          kind: 'stop',
          message: firstError.errorMessage || firstError.content || 'Failed to crawl page',
          type: firstError.errorType || 'CrawlError',
        },
        state: response,
        success: false,
      };
    }

    return {
      content: finalContent,
      state: response,
      success: true,
    };
  }
}

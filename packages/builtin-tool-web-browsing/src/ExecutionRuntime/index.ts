import { crawlResultsPrompt, searchResultsPrompt } from '@lobechat/prompts';
import type {
  BuiltinServerRuntimeOutput,
  CrawlMultiPagesQuery,
  CrawlSinglePageQuery,
  SearchContent,
  SearchImageInput,
  SearchImageRegion,
  SearchServiceImpl,
} from '@lobechat/types';
import type { CrawlSuccessResult } from '@lobechat/web-crawler';

import {
  CRAWL_CONTENT_LIMITED_COUNT,
  CRAWL_MAX_URLS,
  CRAWL_SAVE_MAX_CHARS,
  SEARCH_ITEM_LIMITED_COUNT,
} from '../const';
import type { WebBrowsingSearchQuery } from '../types';
import { crawlWindow } from './crawlWindow';
import {
  executeFetchImages,
  parseMultiImageArgs,
  parseSingleImageArgs,
  type ResolveImages,
} from './fetchImages';

export { CRAWL_SAVE_MAX_CHARS } from '../const';
export type { FetchImageResultItem, FetchImageState, ResolveImages } from './fetchImages';
export {
  FETCH_IMAGES_BATCH_MAX_BASE64_BYTES,
  FETCH_IMAGES_BATCH_SKIPPED_ERROR,
} from './fetchImages';

const MAX_LOGGED_ERROR_LENGTH = 500;

const ALLOWED_SEARCH_KEYS = new Set([
  'query',
  'image',
  'searchCategories',
  'searchEngines',
  'searchTimeRange',
]);
const ALLOWED_IMAGE_KEYS = new Set(['ref', 'region', 'url']);
const ALLOWED_REGION_KEYS = new Set(['x_max', 'x_min', 'y_max', 'y_min']);
const VALID_SEARCH_TIME_RANGES = new Set(['anytime', 'day', 'week', 'month', 'year']);
const ALLOWED_CRAWL_SINGLE_KEYS = new Set(['offset', 'url']);
const ALLOWED_CRAWL_MULTI_KEYS = new Set(['urls']);

const invalidArgumentsOutput = (message: string): BuiltinServerRuntimeOutput => ({
  content: message,
  error: { kind: 'stop', message, type: 'InvalidArguments' },
  success: false,
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const normalizeImageRegion = (region: unknown): { region?: SearchImageRegion; error?: string } => {
  if (region === undefined) return {};
  if (!isRecord(region)) return { error: 'Invalid "image.region": expected an object.' };

  const unknownKeys = Object.keys(region).filter((key) => !ALLOWED_REGION_KEYS.has(key));
  if (unknownKeys.length > 0) {
    return {
      error: `Invalid "image.region" parameter(s): ${unknownKeys.join(', ')}. Allowed parameters are: x_min, y_min, x_max, y_max.`,
    };
  }

  const values: Record<keyof SearchImageRegion, number> = {
    x_max: 1,
    x_min: 0,
    y_max: 1,
    y_min: 0,
  };

  for (const key of ALLOWED_REGION_KEYS) {
    const value = region[key];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
      return {
        error: `Invalid "image.region.${key}": expected a number between 0 and 1.`,
      };
    }
    values[key as keyof SearchImageRegion] = value;
  }

  if (values.x_max <= values.x_min || values.y_max <= values.y_min) {
    return {
      error:
        'Invalid "image.region": x_max must be greater than x_min and y_max must be greater than y_min.',
    };
  }

  return { region: values };
};

const validatePublicImageUrl = (url: string): string | undefined => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'Invalid "image.url": expected a valid http(s) URL.';
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'Invalid "image.url": only http(s) URLs are supported.';
  }
  if (parsed.username || parsed.password) {
    return 'Invalid "image.url": URLs with embedded credentials are not supported.';
  }
};

const IMAGE_SEARCH_EMPTY_RESULT_PROMPT =
  '<searchResults>No matching images found. This is the final answer for this exact query. Rewrite with shorter or more general keywords, or provide a different/clearer reference image (image.ref or image.url) to try again. Do not resend the exact same parameters.</searchResults>';

const IMAGE_SEARCH_GUIDANCE = `
<imageSearchGuidance>
The first ${SEARCH_ITEM_LIMITED_COUNT} entries are image results: \`title\` is the source page title, \`imageAlt\` is the image's own alt description, \`content\` is the result summary, \`imgSrc\` is the display URL for a clear image you can show directly to the user with Markdown (\`![](imgSrc)\`), and \`url\` is the source page for the image. Pick a few high-quality images that best match the user's request by their title, \`imageAlt\`, and summary; do not dump irrelevant results, and you do not need to view every image.
Present the selected images visually so the user can see them, rather than answering with only a list of web links. Choose a suitable visual presentation for the current environment: when <inline_visuals> is present in context, an inline a2ui block with ImageGrid (url = imgSrc, caption = short label, href = source url) presents uniform image cards cleanly; you may also use another suitable image-presentation tool if available. Use Markdown image syntax with imgSrc verbatim and url credited when falling back to plain Markdown, and do not repeat the same images in multiple formats in one reply.
When the summary is not enough to judge visual details (such as color, background, composition, or style) or candidates are hard to choose between, use \`fetchSingleImage\` to view one image or \`fetchMultiImage\` to view up to 12 candidates and compare them, confirming they match the user's intent before showing them.
\`imgSrc\` and \`thumbnail\` may be temporary cached links (for example, DeepSeek cached links expire in about 7 days) or direct links to origin hosts. Use them exactly as returned: do not modify URL parameters or suffixes, and do not construct new URLs. Never promise permanent availability; if an image fails to load, run the image search again.
For a follow-up image-to-image search on one of these images, pass its \`imgSrc\` as \`image.url\`.
</imageSearchGuidance>`;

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
  /** A shared tool grant may allow only multi-page crawls. */
  canCrawlSinglePage?: boolean;
  /**
   * Whether a device-capable browser fallback (`agent-browser` skill) is available in this run.
   * When `false`, crawl-failure guidance omits `agent-browser` so the model does not hunt for
   * an unavailable skill; when `undefined`, uses conditional phrasing.
   */
  canUseBrowserSkill?: boolean;
  documentService?: WebBrowsingDocumentService;
  resolveImageRef?: (ref: string) => Promise<{ base64?: string; url?: string }>;
  resolveImages?: ResolveImages;
  searchService: SearchServiceImpl;
}

export class WebBrowsingExecutionRuntime {
  private canCrawlSinglePage: boolean;
  private canUseBrowserSkill?: boolean;
  private documentService?: WebBrowsingDocumentService;
  private resolveImageRef?: (ref: string) => Promise<{ base64?: string; url?: string }>;
  private resolveImages?: ResolveImages;
  private searchService: SearchServiceImpl;

  constructor(options: WebBrowsingRuntimeOptions) {
    this.searchService = options.searchService;
    this.documentService = options.documentService;
    this.canCrawlSinglePage = options.canCrawlSinglePage ?? true;
    this.canUseBrowserSkill = options.canUseBrowserSkill;
    this.resolveImageRef = options.resolveImageRef;
    this.resolveImages = options.resolveImages;
  }

  async search(
    args: WebBrowsingSearchQuery,
    options?: { signal?: AbortSignal },
  ): Promise<BuiltinServerRuntimeOutput> {
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return invalidArgumentsOutput('search requires an object with a non-empty "query" string.');
    }

    const unknownKeys = findUnknownKeys(args, ALLOWED_SEARCH_KEYS);
    if (unknownKeys.length > 0) {
      return invalidArgumentsOutput(
        `Invalid parameter(s) for search: ${unknownKeys.join(', ')}. Allowed parameters are: query, image, searchCategories, searchEngines, searchTimeRange.`,
      );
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

    for (const [name, value] of [
      ['searchCategories', args.searchCategories],
      ['searchEngines', args.searchEngines],
    ] as const) {
      if (
        value !== undefined &&
        (!Array.isArray(value) || !value.every((item) => typeof item === 'string'))
      ) {
        return invalidArgumentsOutput(`Invalid "${name}": expected an array of strings.`);
      }
    }

    const hasImageInput = args.image !== undefined;
    const isImageSearch = hasImageInput || (args.searchCategories?.includes('images') ?? false);

    if (!hasImageInput && (typeof args.query !== 'string' || args.query.trim().length === 0)) {
      return invalidArgumentsOutput('search requires a non-empty "query" string.');
    }
    if (args.query !== undefined && typeof args.query !== 'string') {
      return invalidArgumentsOutput('"query" must be a string when provided.');
    }

    let imageInput: SearchImageInput | undefined;
    if (hasImageInput) {
      if (!isRecord(args.image)) {
        return invalidArgumentsOutput('Invalid "image": expected an object.');
      }

      const unknownImageKeys = findUnknownKeys(args.image, ALLOWED_IMAGE_KEYS);
      if (unknownImageKeys.length > 0) {
        return invalidArgumentsOutput(
          `Invalid "image" parameter(s): ${unknownImageKeys.join(', ')}. Allowed parameters are: ref, url, region.`,
        );
      }

      const ref = args.image.ref;
      const url = args.image.url;
      if (ref !== undefined && (typeof ref !== 'string' || ref.trim().length === 0)) {
        return invalidArgumentsOutput('Invalid "image.ref": expected a non-empty string.');
      }
      if (url !== undefined && (typeof url !== 'string' || url.trim().length === 0)) {
        return invalidArgumentsOutput('Invalid "image.url": expected a non-empty string.');
      }
      if (ref === undefined && url === undefined) {
        return invalidArgumentsOutput('Image search requires "image.ref" or "image.url".');
      }

      const normalizedRegion = normalizeImageRegion(args.image.region);
      if (normalizedRegion.error) {
        return invalidArgumentsOutput(normalizedRegion.error);
      }

      if (ref === undefined && typeof url === 'string') {
        const urlError = validatePublicImageUrl(url.trim());
        if (urlError) return invalidArgumentsOutput(urlError);
      }

      if (typeof ref === 'string') {
        if (!this.resolveImageRef) {
          return invalidArgumentsOutput(
            'Unable to resolve "image.ref" in this execution environment; provide a public "image.url" instead.',
          );
        }

        try {
          const resolved = await this.resolveImageRef(ref.trim());
          const resolvedUrl = resolved?.url?.trim();
          const resolvedBase64 = resolved?.base64?.trim();
          if (!resolvedUrl && !resolvedBase64) {
            return invalidArgumentsOutput(
              `Unable to resolve "image.ref" "${ref}": the resolver returned no image URL or data.`,
            );
          }

          imageInput = {
            ...(resolvedUrl ? { url: resolvedUrl } : { base64: resolvedBase64 }),
            ...(normalizedRegion.region ? { region: normalizedRegion.region } : {}),
          };
        } catch (error) {
          return invalidArgumentsOutput(
            `Unable to resolve "image.ref" "${ref}": ${(error as Error).message}`,
          );
        }
      } else {
        imageInput = {
          ...(typeof url === 'string' ? { url: url.trim() } : {}),
          ...(normalizedRegion.region ? { region: normalizedRegion.region } : {}),
        };
      }
    }

    try {
      const data = await this.searchService.webSearch(
        {
          query: typeof args.query === 'string' ? args.query : '',
          ...(args.searchCategories ? { searchCategories: args.searchCategories } : {}),
          ...(args.searchEngines ? { searchEngines: args.searchEngines } : {}),
          ...(args.searchTimeRange ? { searchTimeRange: args.searchTimeRange } : {}),
          ...(imageInput ? { image: imageInput } : {}),
        },
        options,
      );

      // If search failed with error detail, return as failure
      if (data.errorDetail) {
        return {
          content: data.errorDetail,
          error: { message: data.errorDetail },
          state: data,
          success: false,
        };
      }

      if (isImageSearch && data.results.length === 0) {
        return { content: IMAGE_SEARCH_EMPTY_RESULT_PROMPT, state: data, success: true };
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
          ...(item.imageAlt && { imageAlt: item.imageAlt }),
          ...(item.thumbnail && { thumbnail: item.thumbnail }),
        }));

      // Convert to XML format to save tokens
      const xmlContent = searchResultsPrompt(searchContent);
      const hasImageResults =
        isImageSearch ||
        data.results
          .slice(0, SEARCH_ITEM_LIMITED_COUNT)
          .some((item) => item.category === 'images' || Boolean(item.imgSrc));
      const content =
        hasImageResults && searchContent.length > 0
          ? `${xmlContent}${IMAGE_SEARCH_GUIDANCE}`
          : xmlContent;

      return { content, state: data, success: true };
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

  async fetchSingleImage(args: unknown): Promise<BuiltinServerRuntimeOutput> {
    const parsed = parseSingleImageArgs(args);
    if ('error' in parsed) return invalidArgumentsOutput(parsed.error);

    return executeFetchImages({
      resolveImages: this.resolveImages,
      urls: [parsed.url],
    });
  }

  async fetchMultiImage(args: unknown): Promise<BuiltinServerRuntimeOutput> {
    const parsed = parseMultiImageArgs(args);
    if ('error' in parsed) return invalidArgumentsOutput(parsed.error);

    return executeFetchImages({
      requestedCount: parsed.requestedCount,
      resolveImages: this.resolveImages,
      urls: parsed.urls,
    });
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
    if (args.urls.length > CRAWL_MAX_URLS) {
      return invalidArgumentsOutput(
        `crawlMultiPages accepts at most ${CRAWL_MAX_URLS} URLs. Split the request into smaller batches.`,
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

    // A multi-page window can instruct the model to re-read a cut first line at offset=1.
    if (this.documentService && offset === undefined) {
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

    const guidance = results.some((item) => isEscalatableCrawlError(item.data))
      ? `\n${formatCrawlFailureGuidance(this.canUseBrowserSkill)}`
      : '';
    const budget = Math.floor(
      (CRAWL_CONTENT_LIMITED_COUNT - guidance.length) / Math.max(1, results.length),
    );
    const content = results.map((item, index) =>
      crawlWindow(item, index, budget, offset ?? 1, this.canCrawlSinglePage),
    );
    const finalContent = crawlResultsPrompt(content) + guidance;

    if (content.length > 0 && content.every((page) => 'errorMessage' in page)) {
      const firstError = content[0];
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

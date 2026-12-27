/**
 * Lobe Web Browsing Executor
 *
 * Handles web search and page crawling tool calls.
 */
import {
  buildImageRefCandidates,
  matchImageRef,
  resolveCurrentUserMessageId,
  WebBrowsingApiName,
  WebBrowsingManifest,
} from '@lobechat/builtin-tool-web-browsing';
import {
  type FetchImageResultItem,
  type ResolveImages,
  type WebBrowsingDocumentService,
  WebBrowsingExecutionRuntime,
} from '@lobechat/builtin-tool-web-browsing/executionRuntime';
import {
  type BuiltinServerRuntimeOutput,
  type BuiltinToolContext,
  type BuiltinToolResult,
  type CrawlMultiPagesQuery,
  type CrawlSinglePageQuery,
  type MessageMapScope,
  type SearchQuery,
} from '@lobechat/types';
import { BaseExecutor, SEARCH_SEARXNG_NOT_CONFIG } from '@lobechat/types';
import { imageUrlToBase64 } from '@lobechat/utils/imageToBase64';
import { isDesktopLocalStaticServerUrl } from '@lobechat/utils/url';

import { agentDocumentService } from '@/services/agentDocument';
import { searchService } from '@/services/search';
import {
  type StoreRemoteImageInput,
  type StoreRemoteImageResult,
  webBrowsingService,
} from '@/services/webBrowsing';
import { getChatStoreState } from '@/store/chat';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

const FETCH_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

const unsupportedImageFormat = (mimeType: string) => {
  const format = /^[\w.+-]+\/[\w.+-]+$/.test(mimeType) ? mimeType : 'unknown';
  return `unsupported image format (${format}); only JPEG, PNG, WebP, and GIF are supported`;
};

const toFetchImageResult = (
  sourceUrl: string,
  result: StoreRemoteImageResult,
): FetchImageResultItem => {
  if (result.error) return { error: result.error, sourceUrl };
  if (!result.fileId || !result.mediaType || !result.url) {
    return { error: 'image data is unavailable', sourceUrl };
  }
  if (!ALLOWED_IMAGE_MIME_TYPES.has(result.mediaType)) {
    return { error: unsupportedImageFormat(result.mediaType), sourceUrl };
  }
  if (!/^https?:\/\//i.test(result.url)) {
    return { error: 'stored image URL is not accessible', sourceUrl };
  }

  return {
    ...(typeof result.bytes === 'number' ? { bytes: result.bytes } : {}),
    fileId: result.fileId,
    mediaType: result.mediaType,
    sourceUrl,
    url: result.url,
  };
};

const describeFetchImageError = (error: unknown): string => {
  if (error instanceof RangeError) return 'image exceeds the 5 MB size limit';
  if (error instanceof Error && error.name === 'AbortError') return 'image request was aborted';
  if (error instanceof Error && error.name === 'TimeoutError') {
    return 'image download timed out after 15s';
  }
  return 'failed to fetch image';
};

const getConversationMessages = (ctx: BuiltinToolContext) => {
  if (!ctx.agentId && !ctx.groupId) return undefined;

  const key = messageMapKey({
    agentId: ctx.agentId ?? '',
    documentId: ctx.documentId ?? undefined,
    groupId: ctx.groupId,
    scope: (ctx.scope ?? undefined) as MessageMapScope | undefined,
    subAgentId: ctx.subAgentId,
    threadId: ctx.threadId ?? undefined,
    topicId: ctx.topicId,
  });

  return getChatStoreState().dbMessagesMap[key];
};

const collectConversationAttachmentUrls = (messages: unknown): Set<string> => {
  const urls = new Set<string>();
  if (!Array.isArray(messages)) return urls;

  for (const message of messages) {
    if (message?.role !== 'user' || !Array.isArray(message?.imageList)) continue;

    for (const image of message.imageList) {
      if (typeof image?.url === 'string' && image.url.trim()) urls.add(image.url.trim());
    }
  }

  return urls;
};

/**
 * Fetch images in the client runtime, persist them server-side, and attach only
 * the returned http(s) file URLs to `state.images`.
 */
const createClientResolveImages =
  (ctx: BuiltinToolContext): ResolveImages =>
  async (urls) => {
    const uniqueUrls = [...new Set(urls)];
    const abortedResults = () =>
      uniqueUrls.map((sourceUrl) => ({ error: 'image request was aborted', sourceUrl }));

    if (ctx.signal?.aborted) {
      return abortedResults();
    }

    const attachmentUrls = collectConversationAttachmentUrls(getConversationMessages(ctx));
    const localErrors = new Map<string, FetchImageResultItem>();
    const inputsByUrl = new Map<string, StoreRemoteImageInput>();

    await Promise.all(
      uniqueUrls.map(async (sourceUrl) => {
        if (!isDesktopLocalStaticServerUrl(sourceUrl) || !attachmentUrls.has(sourceUrl)) {
          inputsByUrl.set(sourceUrl, { url: sourceUrl });
          return;
        }

        try {
          const { base64, mimeType } = await imageUrlToBase64(sourceUrl, {
            maxBytes: FETCH_IMAGE_MAX_BYTES,
          });
          if (typeof mimeType !== 'string' || !ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) {
            localErrors.set(sourceUrl, {
              error: unsupportedImageFormat(typeof mimeType === 'string' ? mimeType : 'unknown'),
              sourceUrl,
            });
            return;
          }

          inputsByUrl.set(sourceUrl, {
            dataUrl: `data:${mimeType};base64,${base64}`,
            sourceUrl,
          });
        } catch (error) {
          localErrors.set(sourceUrl, {
            error: describeFetchImageError(error),
            sourceUrl,
          });
        }
      }),
    );

    if (ctx.signal?.aborted) {
      return abortedResults();
    }

    const orderedInputs = uniqueUrls.flatMap((sourceUrl) => {
      const input = inputsByUrl.get(sourceUrl);
      return input ? [input] : [];
    });

    const serverResults = new Map<string, StoreRemoteImageResult>();
    if (orderedInputs.length > 0) {
      try {
        const response = await webBrowsingService.storeRemoteImages(orderedInputs);
        for (const result of response.results ?? []) {
          serverResults.set(result.sourceUrl, result);
        }
      } catch (error) {
        const message =
          error instanceof Error && error.message ? error.message : 'failed to fetch image';
        for (const input of orderedInputs) {
          const sourceUrl = 'url' in input ? input.url : input.sourceUrl;
          localErrors.set(sourceUrl, { error: message, sourceUrl });
        }
      }
    }

    if (ctx.signal?.aborted) {
      return abortedResults();
    }

    return uniqueUrls.map((sourceUrl) => {
      const localError = localErrors.get(sourceUrl);
      if (localError) return localError;

      const serverResult = serverResults.get(sourceUrl);
      if (!serverResult) return { error: 'no image returned', sourceUrl };
      return toFetchImageResult(sourceUrl, serverResult);
    });
  };

const createDocumentService = (ctx: BuiltinToolContext): WebBrowsingDocumentService => ({
  createDocument: async (params) => {
    const doc = await webBrowsingService.upsertCrawledDocument({
      ...params,
      topicId: ctx.topicId ?? undefined,
    });
    if (ctx.agentId) {
      await agentDocumentService.associateDocument({ agentId: ctx.agentId, documentId: doc.id });
    }
    return doc;
  },
});

const toCrawlToolResult = (result: BuiltinServerRuntimeOutput): BuiltinToolResult => {
  if (result.success) {
    return { content: result.content, state: result.state, success: true };
  }

  const errorObj = result.error as { message?: string; type?: string } | undefined;
  return {
    content: result.content,
    error: {
      body: result.error,
      message: errorObj?.message || 'Crawl failed',
      type: errorObj?.type || 'PluginServerError',
    },
    state: result.state,
    success: false,
  };
};

class WebBrowsingExecutor extends BaseExecutor<typeof WebBrowsingApiName> {
  readonly identifier = WebBrowsingManifest.identifier;
  protected readonly apiEnum = WebBrowsingApiName;

  /**
   * Search the web
   */
  search = async (params: SearchQuery, ctx: BuiltinToolContext): Promise<BuiltinToolResult> => {
    try {
      if (ctx.signal?.aborted) {
        return { stop: true, success: false };
      }

      const runtime = new WebBrowsingExecutionRuntime({
        resolveImageRef: async (ref) => {
          const messages = getConversationMessages(ctx);
          if (!messages || messages.length === 0) {
            throw new Error(
              "Image ref resolution requires this conversation's message cache in the current client runtime. Use a public image.url instead, or activate this conversation and retry.",
            );
          }

          const candidate = matchImageRef({
            currentMessageId: resolveCurrentUserMessageId(messages, ctx.messageId),
            messages,
            ref,
          });

          if (!candidate) {
            const availableRefs = [
              ...new Set(buildImageRefCandidates(messages).map((item) => item.ref)),
            ];
            throw new Error(
              `Image ref "${ref}" was not found. Available refs: ${availableRefs.length > 0 ? availableRefs.join(', ') : '(none)'}`,
            );
          }

          const url = candidate.item.url?.trim();
          if (!url) throw new Error(`Image ref "${ref}" has no image URL.`);

          if (/^data:image\/[^;]+;base64,/i.test(url)) {
            return { base64: url.replace(/^data:image\/[^;]+;base64,/i, '') };
          }
          const isDesktopLocal = isDesktopLocalStaticServerUrl(url);
          if (!isDesktopLocal && !/^https?:\/\//i.test(url)) {
            throw new Error(
              `Image ref "${ref}" resolved to an unsupported URL. Use a public image.url instead.`,
            );
          }
          if (isDesktopLocal) {
            const { base64, mimeType } = await imageUrlToBase64(url, {
              maxBytes: FETCH_IMAGE_MAX_BYTES,
            });
            if (typeof mimeType !== 'string' || !ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) {
              throw new Error(unsupportedImageFormat(mimeType));
            }
            return { base64 };
          }

          return { url };
        },
        searchService,
      });
      const result = await runtime.search(params, { signal: ctx.signal });

      if (result.success) {
        return { content: result.content, state: result.state, success: true };
      }

      const error = result.error as { message?: string; type?: string } | undefined;
      if (error?.message === SEARCH_SEARXNG_NOT_CONFIG) {
        return {
          error: {
            body: { provider: 'searxng' },
            message: 'SearXNG is not configured',
            type: 'PluginSettingsInvalid',
          },
          success: false,
        };
      }

      return {
        content: result.content,
        error: {
          body: result.error,
          message: error?.message || 'Search failed',
          type: error?.type || 'PluginServerError',
        },
        success: false,
      };
    } catch (e) {
      const err = e as Error;
      if (err.name === 'AbortError' || err.message.includes('The user aborted a request.')) {
        return { stop: true, success: false };
      }
      return {
        error: { body: e, message: err.message, type: 'PluginServerError' },
        success: false,
      };
    }
  };

  /**
   * Crawl a single page (supports 1-based `offset` paging)
   */
  crawlSinglePage = async (
    params: CrawlSinglePageQuery,
    ctx: BuiltinToolContext,
  ): Promise<BuiltinToolResult> => {
    return this.runCrawl(ctx, (runtime) => runtime.crawlSinglePage(params));
  };

  /**
   * Crawl multiple pages
   */
  crawlMultiPages = async (
    params: CrawlMultiPagesQuery,
    ctx: BuiltinToolContext,
  ): Promise<BuiltinToolResult> => {
    return this.runCrawl(ctx, (runtime) => runtime.crawlMultiPages(params));
  };

  /**
   * View a single image URL's actual visual content
   */
  fetchSingleImage = async (
    params: { url: string },
    ctx: BuiltinToolContext,
  ): Promise<BuiltinToolResult> => {
    return this.runFetchImages(ctx, (runtime) => runtime.fetchSingleImage(params));
  };

  /**
   * View up to 12 image URLs for side-by-side comparison
   */
  fetchMultiImage = async (
    params: { urls: string[] },
    ctx: BuiltinToolContext,
  ): Promise<BuiltinToolResult> => {
    return this.runFetchImages(ctx, (runtime) => runtime.fetchMultiImage(params));
  };

  private runFetchImages = async (
    ctx: BuiltinToolContext,
    invoke: (runtime: WebBrowsingExecutionRuntime) => Promise<BuiltinServerRuntimeOutput>,
  ): Promise<BuiltinToolResult> => {
    try {
      if (ctx.signal?.aborted) {
        return { stop: true, success: false };
      }

      const runtime = new WebBrowsingExecutionRuntime({
        resolveImages: createClientResolveImages(ctx),
        searchService,
      });

      return toCrawlToolResult(await invoke(runtime));
    } catch (e) {
      const err = e as Error;
      if (err.name === 'AbortError' || err.message.includes('The user aborted a request.')) {
        return { stop: true, success: false };
      }
      return {
        error: { body: e, message: err.message, type: 'PluginServerError' },
        success: false,
      };
    }
  };

  private runCrawl = async (
    ctx: BuiltinToolContext,
    invoke: (runtime: WebBrowsingExecutionRuntime) => Promise<BuiltinServerRuntimeOutput>,
  ): Promise<BuiltinToolResult> => {
    try {
      if (ctx.signal?.aborted) {
        return { stop: true, success: false };
      }

      const runtime = new WebBrowsingExecutionRuntime({
        documentService: ctx.topicId ? createDocumentService(ctx) : undefined,
        searchService,
      });

      return toCrawlToolResult(await invoke(runtime));
    } catch (e) {
      const err = e as Error;
      if (err.name === 'AbortError' || err.message.includes('The user aborted a request.')) {
        return { stop: true, success: false };
      }
      return {
        error: { body: e, message: err.message, type: 'PluginServerError' },
        success: false,
      };
    }
  };
}

// Export the executor instance for registration
export const webBrowsing = new WebBrowsingExecutor();

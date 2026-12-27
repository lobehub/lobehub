/**
 * Lobe Web Browsing Executor
 *
 * Handles web search and page crawling tool calls.
 */
import { WebBrowsingApiName, WebBrowsingManifest } from '@lobechat/builtin-tool-web-browsing';
import {
  type WebBrowsingDocumentService,
  WebBrowsingExecutionRuntime,
} from '@lobechat/builtin-tool-web-browsing/executionRuntime';
import {
  type BuiltinServerRuntimeOutput,
  type BuiltinToolContext,
  type BuiltinToolResult,
  type CrawlMultiPagesQuery,
  type CrawlSinglePageQuery,
  type SearchQuery,
} from '@lobechat/types';
import { BaseExecutor, SEARCH_SEARXNG_NOT_CONFIG } from '@lobechat/types';

import { agentDocumentService } from '@/services/agentDocument';
import { searchService } from '@/services/search';
import { webBrowsingService } from '@/services/webBrowsing';

const searchRuntime = new WebBrowsingExecutionRuntime({ searchService });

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

      const result = await searchRuntime.search(params, { signal: ctx.signal });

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

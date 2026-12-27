import {
  type ImageSearchMode,
  type SearchParams,
  type UniformSearchResponse,
} from '@lobechat/types';
import { SEARCH_SEARXNG_NOT_CONFIG } from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import { toolsEnv } from '@/envs/tools';
import { SearXNGClient } from '@/server/services/search/impls/searxng/client';

import { type SearchServiceImpl } from '../type';

const parseHostname = (url: string, parsedUrl?: string[]): string => {
  // SearXNG's parsed_url is [scheme, host, path, ...]; tolerate single-element forms too.
  const fallback = parsedUrl?.[1] || parsedUrl?.[0] || '';
  if (!url) return fallback;

  try {
    return new URL(url).hostname;
  } catch {
    return fallback;
  }
};

/**
 * SearXNG implementation of the search service
 */
export class SearXNGImpl implements SearchServiceImpl {
  get imageSearchModes(): readonly ImageSearchMode[] {
    return toolsEnv.SEARXNG_URL ? ['text_to_image'] : [];
  }

  async query(query: string, params?: SearchParams): Promise<UniformSearchResponse> {
    if (!toolsEnv.SEARXNG_URL) {
      throw new TRPCError({ code: 'NOT_IMPLEMENTED', message: SEARCH_SEARXNG_NOT_CONFIG });
    }

    const client = new SearXNGClient(toolsEnv.SEARXNG_URL);

    try {
      let costTime = 0;
      const startAt = Date.now();
      const data = await client.search(query, {
        categories: params?.searchCategories,
        engines: params?.searchEngines,
        time_range: params?.searchTimeRange,
      });
      costTime = Date.now() - startAt;

      return {
        costTime,
        query,
        resultNumbers: data.number_of_results,
        results: data.results.map((item) => ({
          category: item.category,
          content: item.content || '',
          engines: item.engines,
          imgSrc: item.img_src || undefined,
          parsedUrl: parseHostname(item.url, item.parsed_url),
          publishedDate: item.publishedDate || undefined,
          score: item.score,
          thumbnail: item.thumbnail || item.thumbnail_src || undefined,
          title: item.title,
          url: item.url,
        })),
      };
    } catch (e) {
      console.error(e);

      throw new TRPCError({
        code: 'SERVICE_UNAVAILABLE',
        message: (e as Error).message,
      });
    }
  }
}

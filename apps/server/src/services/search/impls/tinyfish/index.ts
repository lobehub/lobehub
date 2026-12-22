import {
  type SearchParams,
  type UniformSearchResponse,
  type UniformSearchResult,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import debug from 'debug';

import { type SearchServiceImpl } from '../type';
import { type TinyFishResponse, type TinyFishSearchParameters } from './type';

const log = debug('lobe-search:TinyFish');

const recencyMinutesMapping: Record<string, number> = {
  day: 1440,
  month: 43_200,
  week: 10_080,
  year: 525_600,
};

/**
 * TinyFish implementation of the search service
 * https://docs.tinyfish.ai/tinysearch/api/search
 */
export class TinyFishImpl implements SearchServiceImpl {
  private get apiKey(): string | undefined {
    return process.env.TINYFISH_API_KEY;
  }

  private get baseUrl(): string {
    return 'https://api.search.tinyfish.ai';
  }

  async query(query: string, params: SearchParams = {}): Promise<UniformSearchResponse> {
    log('Starting TinyFish query with query: "%s", params: %o', query, params);

    // TinyFish searches one domain type per request: news, research papers, or the general web
    const category = params?.searchCategories?.find((cat) => ['news', 'science'].includes(cat));
    const domainType: TinyFishSearchParameters['domain_type'] =
      category === 'news' ? 'news' : category === 'science' ? 'research_paper' : undefined;

    const recencyMinutes =
      params?.searchTimeRange && params.searchTimeRange !== 'anytime'
        ? recencyMinutesMapping[params.searchTimeRange]
        : undefined;

    const searchParams: TinyFishSearchParameters = {
      domain_type: domainType,
      query,
      // Research papers reject recency_minutes with HTTP 400; they filter by publication year
      ...(domainType === 'research_paper'
        ? {
            pub_year_min:
              recencyMinutes && new Date(Date.now() - recencyMinutes * 60_000).getUTCFullYear(),
          }
        : { recency_minutes: recencyMinutes }),
    };

    const url = new URL(this.baseUrl);
    for (const [key, value] of Object.entries(searchParams)) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    log('Constructed request url: %s', url.toString());

    let response: Response;
    const startAt = Date.now();
    let costTime: number;
    try {
      response = await fetch(url.toString(), {
        headers: { 'X-API-Key': this.apiKey ? this.apiKey : '' },
        method: 'GET',
      });
      log('Received response with status: %d', response.status);
      costTime = Date.now() - startAt;
    } catch (error) {
      log.extend('error')('TinyFish fetch error: %o', error);
      throw new TRPCError({
        cause: error,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Failed to connect to TinyFish.',
      });
    }

    if (!response.ok) {
      const errorBody = await response.text();
      log.extend('error')(
        `TinyFish request failed with status ${response.status}: %s`,
        errorBody.length > 200 ? `${errorBody.slice(0, 200)}...` : errorBody,
      );
      throw new TRPCError({
        cause: errorBody,
        code: 'SERVICE_UNAVAILABLE',
        message: `TinyFish request failed: ${response.statusText}`,
      });
    }

    try {
      const tinyfishResponse = (await response.json()) as TinyFishResponse;

      log('Parsed TinyFish response: %o', tinyfishResponse);

      const results = tinyfishResponse.results || [];
      const mappedResults = results.map((result, index): UniformSearchResult => ({
        category: category || 'general',
        content: result.snippet || '',
        engines: ['tinyfish'],
        parsedUrl: result.url ? new URL(result.url).hostname : '',
        // Results arrive ranked; turn the position into a descending score
        score: results.length > 0 ? 1 - index / results.length : 0,
        title: result.title || '',
        url: result.url,
      }));

      log('Mapped %d results to SearchResult format', mappedResults.length);

      return {
        costTime,
        query,
        resultNumbers: mappedResults.length,
        results: mappedResults,
      };
    } catch (error) {
      log.extend('error')('Error parsing TinyFish response: %o', error);
      throw new TRPCError({
        cause: error,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to parse TinyFish response.',
      });
    }
  }
}

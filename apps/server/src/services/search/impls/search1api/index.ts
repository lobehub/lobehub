import {
  type SearchParams,
  type UniformSearchResponse,
  type UniformSearchResult,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import debug from 'debug';
import urlJoin from 'url-join';

import { type SearchServiceImpl } from '../type';
import { type Search1ApiRawResponse, type TimeRange } from './type';

const timeRangeMapping: Record<string, TimeRange | undefined> = {
  day: 'day',
  month: 'month',
  week: 'month', // Search1API doesn't support 'week', map to closest
  year: 'year',
};

interface Search1APIQueryParams {
  crawl_results?: 0 | 1;
  exclude_sites?: string[];
  image?: boolean;
  include_sites?: string[];
  language?: string;
  max_results: number;
  query: string;
  time_range?: string;
}

const log = debug('lobe-search:search1api');

/**
 * Search1API implementation of the search service
 * Primarily used for web crawling
 */
export class Search1APIImpl implements SearchServiceImpl {
  readonly useAutoSearchEngineSelection = true;

  private get apiKey(): string | undefined {
    return process.env.SEARCH1API_SEARCH_API_KEY || process.env.SEARCH1API_API_KEY;
  }

  /**
   * Whether this provider has the credentials it needs. The service asks every
   * provider before it blames a failed search on the providers themselves: a
   * deployment with no key configured has to hear that, not "every provider
   * returned an error".
   */
  isConfigured(): boolean {
    return !!this.apiKey;
  }

  private get baseUrl(): string {
    // Assuming the base URL is consistent with the crawl endpoint
    return 'https://api.search1api.com';
  }

  async query(query: string, params: SearchParams = {}): Promise<UniformSearchResponse> {
    log('Starting Search1API query with query: "%s", params: %o', query, params);
    const endpoint = urlJoin(this.baseUrl, '/search');

    const defaultQueryParams: Search1APIQueryParams = {
      crawl_results: 0, // Default is no crawling
      image: false,
      max_results: 15, // Default max results
      query,
    };

    const body: Search1APIQueryParams[] = [
      {
        ...defaultQueryParams,
        time_range:
          params?.searchTimeRange && params.searchTimeRange !== 'anytime'
            ? timeRangeMapping[params.searchTimeRange]
            : undefined,
      },
    ];

    // Search1API's auto mode chooses the search service per query. Forwarding
    // searchEngines expands one query into multiple service calls.
    // Note: Other SearchParams like searchCategories and Search1API specific
    // params like include_sites, exclude_sites, language are not currently mapped.

    log('Constructed request body: %o', body);

    let response: Response;
    const startAt = Date.now();
    let costTime: number;
    try {
      log('Sending request to endpoint: %s', endpoint);
      response = await fetch(endpoint, {
        body: JSON.stringify(body),
        headers: {
          'Authorization': this.apiKey ? `Bearer ${this.apiKey}` : '',
          'Content-Type': 'application/json',
        },
        method: 'POST',
      });
      log('Received response with status: %d', response.status);
      costTime = Date.now() - startAt;
    } catch (error) {
      log.extend('error')('Search1API fetch error: %o', error);
      throw new TRPCError({
        cause: error,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Failed to connect to Search1API.',
      });
    }

    if (!response.ok) {
      const errorBody = await response.text();
      log.extend('error')(
        `Search1API request failed with status ${response.status}: %s`,
        errorBody.length > 200 ? `${errorBody.slice(0, 200)}...` : errorBody,
      );
      throw new TRPCError({
        cause: errorBody,
        code: 'SERVICE_UNAVAILABLE',
        message: `Search1API request failed: ${response.statusText}`,
      });
    }

    try {
      const rawResponse = (await response.json()) as Search1ApiRawResponse;

      log('Parsed Search1API response: %o', rawResponse);

      const mappedResults = (rawResponse.results || []).flatMap((item) => {
        if (!item.success || !item.data) return [];
        const { results = [], searchParameters } = item.data;
        return results.map((result): UniformSearchResult => {
          const searchService = searchParameters?.search_service;

          return {
            category: 'general',
            content: result.content || result.snippet || '',
            engines: searchService ? [searchService] : [],
            parsedUrl: result.link ? new URL(result.link).hostname : '',
            score: 1,
            title: result.title || '',
            url: result.link,
          };
        });
      });

      log('Mapped %d results to SearchResult format', mappedResults.length);

      return {
        costTime,
        query,
        resultNumbers: mappedResults.length,
        results: mappedResults,
      };
    } catch (error) {
      log.extend('error')('Error parsing Search1API response: %o', error);
      throw new TRPCError({
        cause: error,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to parse Search1API response.',
      });
    }
  }
}

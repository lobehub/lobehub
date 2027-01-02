import {
  type SearchParams,
  type UniformSearchResponse,
  type UniformSearchResult,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import debug from 'debug';
import urlJoin from 'url-join';

import { type SearchServiceImpl } from '../type';
import { type SerpWizResponse, type SerpWizSearchParameters } from './type';

const log = debug('lobe-search:SerpWiz');

const timeRangeMapping = {
  day: 'qdr:d',
  month: 'qdr:m',
  week: 'qdr:w',
  year: 'qdr:y',
};

/**
 * SerpWiz implementation of the search service
 * Returns Google Search results (10 per page)
 */
export class SerpWizImpl implements SearchServiceImpl {
  private get apiKey(): string | undefined {
    return process.env.SERPWIZ_API_KEY;
  }

  private get baseUrl(): string {
    return 'https://api.serpwiz.com';
  }

  async query(query: string, params: SearchParams = {}): Promise<UniformSearchResponse> {
    log('Starting SerpWiz query with query: "%s", params: %o', query, params);
    const endpoint = urlJoin(this.baseUrl, '/v1/google/search');

    const body: SerpWizSearchParameters = {
      q: query,
      tbs:
        params?.searchTimeRange && params.searchTimeRange !== 'anytime'
          ? (timeRangeMapping[params.searchTimeRange as keyof typeof timeRangeMapping] ?? undefined)
          : undefined,
    };

    log('Constructed request body: %o', body);

    const searchParams = new URLSearchParams();
    for (const [key, value] of Object.entries(body)) {
      if (value !== undefined) searchParams.append(key, String(value));
    }

    let response: Response;
    const startAt = Date.now();
    let costTime: number;
    try {
      log('Sending request to endpoint: %s', endpoint);
      response = await fetch(`${endpoint}?${searchParams.toString()}`, {
        headers: {
          'Accept': 'application/json',
          'X-API-Key': this.apiKey ? this.apiKey : '',
        },
        method: 'GET',
      });
      log('Received response with status: %d', response.status);
      costTime = Date.now() - startAt;
    } catch (error) {
      log.extend('error')('SerpWiz fetch error: %o', error);
      throw new TRPCError({
        cause: error,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Failed to connect to SerpWiz.',
      });
    }

    if (!response.ok) {
      const errorBody = await response.text();
      log.extend('error')(
        `SerpWiz request failed with status ${response.status}: %s`,
        errorBody.length > 200 ? `${errorBody.slice(0, 200)}...` : errorBody,
      );
      throw new TRPCError({
        cause: errorBody,
        code: 'SERVICE_UNAVAILABLE',
        message: `SerpWiz request failed: ${response.statusText}`,
      });
    }

    try {
      const serpWizResponse = (await response.json()) as SerpWizResponse;

      log('Parsed SerpWiz response: %o', serpWizResponse);

      const mappedResults = (serpWizResponse.results || []).map(
        (result): UniformSearchResult => ({
          category: 'general',
          content: result.description || '',
          engines: ['serpwiz'],
          parsedUrl: result.url ? new URL(result.url).hostname : '',
          publishedDate: result.date || undefined,
          score: 1,
          title: result.title || '',
          url: result.url,
        }),
      );

      log('Mapped %d results to SearchResult format', mappedResults.length);

      return {
        costTime,
        query,
        resultNumbers: mappedResults.length,
        results: mappedResults,
      };
    } catch (error) {
      log.extend('error')('Error parsing SerpWiz response: %o', error);
      throw new TRPCError({
        cause: error,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to parse SerpWiz response.',
      });
    }
  }
}

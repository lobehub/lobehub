import {
  type SearchParams,
  type UniformSearchResponse,
  type UniformSearchResult,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import debug from 'debug';
import urlJoin from 'url-join';

import { type SearchServiceImpl } from '../type';
import { type ContextSearchParameters, type ContextSearchResponse } from './type';

const log = debug('lobe-search:Context');
const DAY_MS = 86_400_000;
const TIME_RANGE_DAYS: Record<string, number> = {
  day: 1,
  month: 30,
  week: 7,
  year: 365,
};

/**
 * Context.dev implementation of the search service
 */
export class ContextImpl implements SearchServiceImpl {
  private get apiKey(): string | undefined {
    return process.env.CONTEXT_DEV_API_KEY;
  }

  private get baseUrl(): string {
    return 'https://api.context.dev';
  }

  async query(query: string, params: SearchParams = {}): Promise<UniformSearchResponse> {
    log('Starting Context.dev query with query: "%s", params: %o', query, params);
    const endpoint = urlJoin(this.baseUrl, '/v1/search');

    const indexId = params.searchCategories?.includes('news') ? 'news' : 'web';
    const days =
      params.searchTimeRange && params.searchTimeRange !== 'anytime'
        ? TIME_RANGE_DAYS[params.searchTimeRange]
        : undefined;

    const body: ContextSearchParameters = {
      index: {
        id: indexId,
        ...(days ? { date: { from: new Date(Date.now() - days * DAY_MS).toISOString().slice(0, 10) } } : {}),
      },
      limit: 15,
      query: query.slice(0, 500),
    };

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.apiKey) {
      headers['Authorization'] = `Bearer ${this.apiKey}`;
    }

    let response: Response;
    const startAt = Date.now();
    let costTime: number;
    try {
      response = await fetch(endpoint, {
        body: JSON.stringify(body),
        headers,
        method: 'POST',
      });
      costTime = Date.now() - startAt;
    } catch (error) {
      log.extend('error')('Context.dev fetch error: %o', error);
      throw new TRPCError({
        cause: error,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Failed to connect to Context.dev.',
      });
    }

    if (!response.ok) {
      const errorBody = await response.text();
      log.extend('error')(
        `Context.dev request failed with status ${response.status}: %s`,
        errorBody.length > 200 ? `${errorBody.slice(0, 200)}...` : errorBody,
      );
      throw new TRPCError({
        cause: errorBody,
        code: 'SERVICE_UNAVAILABLE',
        message: `Context.dev request failed: ${response.statusText}`,
      });
    }

    try {
      const data = (await response.json()) as ContextSearchResponse;
      const mappedResults = (data.results || []).map(
        (result): UniformSearchResult => ({
          category: indexId === 'news' ? 'news' : 'general',
          content: result.description || '',
          engines: ['context'],
          parsedUrl: result.url ? new URL(result.url).hostname : '',
          publishedDate: result.published_at || undefined,
          score: 0,
          title: result.title || '',
          url: result.url,
        }),
      );

      return {
        costTime,
        query,
        resultNumbers: mappedResults.length,
        results: mappedResults,
      };
    } catch (error) {
      log.extend('error')('Error parsing Context.dev response: %o', error);
      throw new TRPCError({
        cause: error,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to parse Context.dev response.',
      });
    }
  }
}

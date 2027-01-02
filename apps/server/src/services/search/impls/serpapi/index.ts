import {
  type SearchParams,
  type UniformSearchResponse,
  type UniformSearchResult,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import debug from 'debug';

import { type SearchServiceImpl } from '../type';
import { type SerpApiSearchResponse, type SerpApiSearchResult } from './type';

const log = debug('lobe-search:SerpApi');
const logError = log.extend('error');

const timeRangeMapping: Partial<Record<string, string>> = {
  day: 'd',
  month: 'm',
  week: 'w',
  year: 'y',
};

const redactError = (message: string, apiKey: string, requestUrl: string) => {
  const formEncodedKey = new URLSearchParams({ api_key: apiKey }).toString().slice('api_key='.length);
  return message
    .replaceAll(requestUrl, '[REDACTED URL]')
    .replaceAll(encodeURIComponent(apiKey), '[REDACTED]')
    .replaceAll(formEncodedKey, '[REDACTED]')
    .replaceAll(apiKey, '[REDACTED]')
    .replaceAll(/api_key=[^&\s"'<>]+/gi, 'api_key=[REDACTED]')
    .slice(0, 200);
};

const mapResults = (data: SerpApiSearchResponse): UniformSearchResult[] => {
  const results: UniformSearchResult[] = [];
  const appendResult = (result: SerpApiSearchResult, category: 'general' | 'news') => {
    if (!result.link) return;
    const url = URL.parse(result.link);
    if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return;

    results.push({
      category,
      content: result.snippet || '',
      engines: ['serpapi'],
      parsedUrl: url.hostname,
      publishedDate: result.iso_date || result.date,
      score: 1,
      title: result.title || '',
      url: result.link,
    });
  };

  if (data.organic_results?.length) {
    for (const result of data.organic_results) appendResult(result, 'general');
  } else if (data.news_results) {
    for (const result of data.news_results) {
      appendResult(result, 'news');
      if (result.highlight) appendResult(result.highlight, 'news');
      if (result.stories) {
        for (const story of result.stories) appendResult(story, 'news');
      }
    }
  }

  return results;
};

export class SerpApiImpl implements SearchServiceImpl {
  readonly useAutoSearchEngineSelection = true;

  async query(query: string, params: SearchParams = {}): Promise<UniformSearchResponse> {
    const apiKey = process.env.SERPAPI_API_KEY;
    if (!apiKey) {
      throw new TRPCError({
        code: 'SERVICE_UNAVAILABLE',
        message: 'SERPAPI_API_KEY is not configured.',
      });
    }

    const engine = process.env.SERPAPI_ENGINE || 'google_light';
    const searchParams = new URLSearchParams({ api_key: apiKey, engine, q: query });
    if ((engine === 'google' || engine === 'google_light') && params.searchTimeRange) {
      const timeRange = timeRangeMapping[params.searchTimeRange];
      if (typeof timeRange === 'string') searchParams.set('as_qdr', timeRange);
    }

    const requestUrl = `https://serpapi.com/search.json?${searchParams}`;
    const startAt = Date.now();
    let response: Response;
    // Request and upstream error details may contain the API key, even in nested causes.
    try {
      response = await fetch(requestUrl, { method: 'GET' });
    } catch {
      throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Failed to connect to SerpApi.' });
    }
    const costTime = Date.now() - startAt;
    log('Received SerpApi response with status: %d', response.status);

    if (!response.ok) {
      const message = `SerpApi request failed (HTTP ${response.status}).`;
      if (logError.enabled) {
        const body = await response.text().catch(() => '');
        logError('%s', redactError(body ? `${message} ${body}` : message, apiKey, requestUrl));
      } else {
        await response.body?.cancel().catch(() => {});
      }
      throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message });
    }

    let results: UniformSearchResult[] | undefined;
    try {
      const data = (await response.json()) as SerpApiSearchResponse;
      const status = data.search_metadata?.status;
      const error = data.error?.trim();
      const empty =
        data.organic_results_state === 'Fully empty' ||
        data.search_information?.organic_results_state === 'Fully empty' ||
        data.search_information?.news_results_state === 'Fully empty' ||
        (status === 'Success' && error?.includes("hasn't returned any results"));

      if (status !== 'Error' && (empty || !error)) {
        results = empty ? [] : mapResults(data);
      } else if (logError.enabled) {
        logError('%s', redactError(`SerpApi search failed: ${error || status}`, apiKey, requestUrl));
      }
    } catch {
      throw new TRPCError({
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to parse SerpApi response.',
      });
    }

    if (!results) {
      throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'SerpApi search failed.' });
    }

    log('Mapped %d results to SearchResult format', results.length);
    return { costTime, query, resultNumbers: results.length, results };
  }
}

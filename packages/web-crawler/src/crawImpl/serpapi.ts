import type { CrawlImpl, CrawlSuccessResult } from '../type';
import { assertNotChallengePage } from '../utils/challengePage';
import { CrawlerNotConfiguredError, PageNotFoundError, toFetchError } from '../utils/errorType';
import { createHTTPStatusError, parseJSONResponse } from '../utils/response';
import { DEFAULT_TIMEOUT, withTimeout } from '../utils/withTimeout';

interface SerpApiExtractResponse {
  error?: string;
  markdown?: string;
  page_information?: {
    final_url?: string;
    language?: string;
    title?: string;
  };
  search_metadata?: {
    status?: string;
  };
}

const SERPAPI_TIMEOUT = Math.max(DEFAULT_TIMEOUT, 20_000);

const redactError = (value: string, apiKey: string) =>
  value
    .replaceAll(encodeURIComponent(apiKey), '[REDACTED]')
    .replaceAll(new URLSearchParams({ api_key: apiKey }).toString().slice('api_key='.length), '[REDACTED]')
    .replaceAll(apiKey, '[REDACTED]')
    .replaceAll(/api_key=[^&\s"'<>]+/gi, 'api_key=[REDACTED]');

export const serpapi: CrawlImpl = async (url) => {
  const apiKey = process.env.SERPAPI_API_KEY;
  if (!apiKey) throw new CrawlerNotConfiguredError('serpapi');

  const query = new URLSearchParams({ api_key: apiKey, engine: 'extract', url });

  let data: SerpApiExtractResponse;
  try {
    const res = await withTimeout(
      (signal) => fetch(`https://serpapi.com/search.json?${query}`, { signal }),
      SERPAPI_TIMEOUT,
    );

    if (!res.ok) {
      if (res.status === 404) throw new PageNotFoundError(res.statusText);

      throw await createHTTPStatusError(res, 'SerpApi');
    }

    data = await parseJSONResponse<SerpApiExtractResponse>(res, 'SerpApi');
  } catch (e) {
    const normalized = toFetchError(e);
    const error = normalized instanceof Error ? normalized : new Error(String(e));

    // The crawler logs the whole error, not just its message.
    for (const field of ['message', 'stack'] as const) {
      const value = error[field];
      if (value) error[field] = redactError(value, apiKey);
    }
    delete error.cause;
    throw error;
  }

  const errorMessage = data.error?.trim();
  if (errorMessage || data.search_metadata?.status === 'Error') {
    throw new Error(
      errorMessage ? redactError(`SerpApi: ${errorMessage}`, apiKey).slice(0, 200) : 'SerpApi extraction failed',
    );
  }

  const content = data.markdown ?? '';
  const title = data.page_information?.title ?? '';

  assertNotChallengePage({ content, title });

  if (content.length < 100) return;

  return {
    content,
    contentType: 'text',
    length: content.length,
    siteName: new URL(url).hostname,
    title,
    url,
  } satisfies CrawlSuccessResult;
};

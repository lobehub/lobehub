import type { CrawlImpl, CrawlSuccessResult } from '../type';
import { assertNotChallengePage } from '../utils/challengePage';
import { PageNotFoundError, toFetchError } from '../utils/errorType';
import { createHTTPStatusError, parseJSONResponse } from '../utils/response';
import { DEFAULT_TIMEOUT, withTimeout } from '../utils/withTimeout';

interface TinyFishFetchResult {
  description?: string | null;
  final_url?: string | null;
  text?: string | null;
  title?: string | null;
  url: string;
}

interface TinyFishFetchError {
  error: string;
  status?: number;
  url: string;
}

interface TinyFishFetchResponse {
  errors?: TinyFishFetchError[];
  results?: TinyFishFetchResult[];
}

/**
 * TinyFish Fetch renders the page in a browser (JavaScript included) and returns markdown.
 * https://docs.tinyfish.ai/tinyfetch/api/fetch
 */
export const tinyfish: CrawlImpl = async (url) => {
  // Get API key from environment variable
  const apiKey = process.env.TINYFISH_API_KEY;

  let res: Response;

  try {
    res = await withTimeout(
      (signal) =>
        fetch('https://api.fetch.tinyfish.ai', {
          body: JSON.stringify({ format: 'markdown', urls: [url] }),
          headers: {
            'Content-Type': 'application/json',
            'X-API-Key': !apiKey ? '' : apiKey,
          },
          method: 'POST',
          signal,
        }),
      DEFAULT_TIMEOUT,
    );
  } catch (e) {
    throw toFetchError(e);
  }

  if (!res.ok) {
    if (res.status === 404) {
      throw new PageNotFoundError(res.statusText);
    }

    throw await createHTTPStatusError(res, 'TinyFish');
  }

  const data = await parseJSONResponse<TinyFishFetchResponse>(res, 'TinyFish');

  // Per-URL failures come back with HTTP 200 in `errors[]`
  const pageError = data.errors?.[0];
  if (pageError && pageError.status === 404) {
    throw new PageNotFoundError(pageError.error);
  }

  if (!data.results || data.results.length === 0) {
    console.warn('TinyFish API returned no results for URL:', url, pageError?.error ?? '');
    return;
  }

  const firstResult = data.results[0];
  const text = typeof firstResult.text === 'string' ? firstResult.text : '';

  assertNotChallengePage({ content: text, title: firstResult.title ?? undefined });

  // Check if content is empty or too short
  if (!text || text.length < 100) {
    return;
  }

  return {
    content: text,
    contentType: 'text',
    description: firstResult.description || undefined,
    length: text.length,
    siteName: new URL(url).hostname,
    title: firstResult.title || new URL(url).hostname,
    url: firstResult.final_url || firstResult.url || url,
  } satisfies CrawlSuccessResult;
};

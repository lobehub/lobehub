import type { CrawlImpl, CrawlSuccessResult } from '../type';
import { assertNotChallengePage } from '../utils/challengePage';
import { PageNotFoundError, toFetchError } from '../utils/errorType';
import { createHTTPStatusError, parseJSONResponse } from '../utils/response';
import { DEFAULT_TIMEOUT, withTimeout } from '../utils/withTimeout';

interface ExaResults {
  author?: string;
  favicon?: string;
  id?: string;
  image?: string;
  publishedDate?: string;
  summary?: string;
  text: string;
  title: string;
  url: string;
}

interface ExaResponse {
  requestId?: string;
  results: ExaResults[];
}

export const exa: CrawlImpl = async (url) => {
  // Get API key from environment variable
  const apiKey = process.env.EXA_API_KEY;
  const baseUrl = process.env.EXA_URL || 'https://api.exa.ai';

  let res: Response;

  try {
    res = await withTimeout(
      (signal) =>
        fetch(`${baseUrl}/contents`, {
          body: JSON.stringify({
            livecrawl: 'fallback', // always, fallback
            text: true,
            urls: [url],
          }),
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': !apiKey ? '' : apiKey,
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

    throw await createHTTPStatusError(res, 'Exa');
  }

  const data = await parseJSONResponse<ExaResponse>(res, 'Exa');

  if (!data.results || data.results.length === 0) {
    console.warn('Exa API returned no results for URL:', url);
    return;
  }

  const firstResult = data.results[0];

  assertNotChallengePage({ content: firstResult.text, title: firstResult.title });

  // Check if content is empty or too short
  if (!firstResult.text || firstResult.text.length < 100) {
    return;
  }

  return {
    content: firstResult.text,
    contentType: 'text',
    length: firstResult.text.length,
    siteName: new URL(url).hostname,
    title: firstResult.title,
    url: firstResult.url || url,
  } satisfies CrawlSuccessResult;
};

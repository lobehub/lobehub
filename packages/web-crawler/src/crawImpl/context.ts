import type { CrawlImpl, CrawlSuccessResult } from '../type';
import { assertNotChallengePage } from '../utils/challengePage';
import { PageNotFoundError, toFetchError } from '../utils/errorType';
import { createHTTPStatusError, parseJSONResponse } from '../utils/response';
import { DEFAULT_TIMEOUT, withTimeout } from '../utils/withTimeout';

interface ContextScrapeResponse {
  markdown?: {
    data?: string | null;
    error_code?: string | null;
  };
  metadata?: {
    description?: string | null;
    title?: string | null;
  };
}

export const context: CrawlImpl = async (url) => {
  const apiKey = process.env.CONTEXT_DEV_API_KEY;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }

  let res: Response;
  try {
    res = await withTimeout(
      (signal) =>
        fetch('https://api.context.dev/v1/web/scrape', {
          body: JSON.stringify({
            formats: { markdown: true },
            sharedParams: { mainContentOnly: true },
            url,
          }),
          headers,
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

    throw await createHTTPStatusError(res, 'Context.dev');
  }

  const data = await parseJSONResponse<ContextScrapeResponse>(res, 'Context.dev');
  const content = data.markdown?.data;

  if (!content) {
    console.warn('Context.dev API returned no markdown content for URL:', url);
    return;
  }

  assertNotChallengePage({ content });

  if (content.length < 100) {
    return;
  }

  const title = data.metadata?.title || new URL(url).hostname;
  return {
    content,
    contentType: 'text',
    description: data.metadata?.description || undefined,
    length: content.length,
    siteName: new URL(url).hostname,
    title,
    url,
  } satisfies CrawlSuccessResult;
};

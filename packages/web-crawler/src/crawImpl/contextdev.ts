import type { CrawlImpl, CrawlSuccessResult } from '../type';
import { assertNotChallengePage } from '../utils/challengePage';
import { PageNotFoundError, toFetchError } from '../utils/errorType';
import { createHTTPStatusError, parseJSONResponse } from '../utils/response';
import { DEFAULT_TIMEOUT, withTimeout } from '../utils/withTimeout';

interface ContextDevMarkdownResult {
  data?: string | null;
  error_code?: string;
  message?: string;
  requested?: boolean;
  source?: 'html-conversion' | 'markdown-direct';
  success?: boolean | null;
}

interface ContextDevScrapeResponse {
  markdown?: ContextDevMarkdownResult;
  metadata?: {
    description?: string;
    title?: string;
  };
  request_id?: string;
}

export const contextdev: CrawlImpl = async (url) => {
  const apiKey = process.env.CONTEXT_DEV_API_KEY;
  const baseUrl = process.env.CONTEXT_DEV_BASE_URL || 'https://api.context.dev/v1';

  let res: Response;

  try {
    res = await withTimeout(
      (signal) =>
        fetch(`${baseUrl}/web/scrape`, {
          body: JSON.stringify({
            formats: { markdown: true },
            url,
          }),
          headers: {
            'Authorization': !apiKey ? '' : `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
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

    throw await createHTTPStatusError(res, 'Context.dev');
  }

  const data = await parseJSONResponse<ContextDevScrapeResponse>(res, 'Context.dev');

  if (data.markdown?.success === false) {
    console.warn(
      '[Context.dev] Scrape error:',
      data.markdown.message || data.markdown.error_code || 'Unknown error',
    );
    return;
  }

  const markdown = data.markdown?.data;
  const title = data.metadata?.title || '';
  const description = data.metadata?.description || '';

  assertNotChallengePage({ content: markdown ?? undefined, title });

  if (!markdown || markdown.length < 100) {
    return;
  }

  return {
    content: markdown,
    contentType: 'text',
    description,
    length: markdown.length,
    siteName: new URL(url).hostname,
    title,
    url,
  } satisfies CrawlSuccessResult;
};

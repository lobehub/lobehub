import { ssrfSafeFetch } from '@lobechat/ssrf-safe-fetch';

import type { CrawlImpl, CrawlSuccessResult } from '../type';
import { assertNotChallengePage } from '../utils/challengePage';
import {
  BlockedPageError,
  PageNotFoundError,
  toFetchError,
  UnsupportedContentError,
} from '../utils/errorType';
import { MAX_HTML_SIZE } from '../utils/htmlToMarkdown';
import { parseHtmlToMarkdown } from '../utils/parseHtmlToMarkdown';
import { createHTTPStatusError } from '../utils/response';
import { isNonDocumentContentType } from '../utils/urlPreflight';
import { DEFAULT_TIMEOUT, withTimeout } from '../utils/withTimeout';

const mixinHeaders = {
  // Accepted content types
  'Accept':
    'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
  // Accepted encoding methods
  'Accept-Encoding': 'gzip, deflate, br',
  // Accepted languages
  'Accept-Language': 'en-US,en;q=0.9,zh;q=0.8',
  // Cache control
  'Cache-Control': 'max-age=0',
  // Connection type
  'Connection': 'keep-alive',
  // Indicates which site the request is from
  'Referer': 'https://www.google.com/',
  // Upgrade insecure requests
  'Upgrade-Insecure-Requests': '1',
  // Simulate real browser User-Agent
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
  // Prevent cross-site request forgery
  'sec-ch-ua': '"Google Chrome";v="121", "Not A(Brand";v="99", "Chromium";v="121"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"',
  'sec-fetch-dest': 'document',
  'sec-fetch-mode': 'navigate',
  'sec-fetch-site': 'none',
  'sec-fetch-user': '?1',
};

export const naive: CrawlImpl = async (url, { filterOptions }) => {
  let res: Response;

  try {
    res = await withTimeout(async (signal) => {
      const streamed = await ssrfSafeFetch(
        url,
        {
          headers: mixinHeaders,
          signal,
        },
        { maxContentLength: MAX_HTML_SIZE },
      );
      // ssrfSafeFetch resolves at the headers; buffer the capped body under the same
      // timeout so a server that keeps dripping bytes cannot stall the crawl.
      const body = streamed.body ? await streamed.arrayBuffer() : null;
      return new Response(body, streamed);
    }, DEFAULT_TIMEOUT);
  } catch (e) {
    throw toFetchError(e);
  }

  if (res.status === 404 || res.status === 410) {
    throw new PageNotFoundError(res.statusText, res.status);
  }

  if (!res.ok) {
    throw await createHTTPStatusError(res, 'Naive');
  }

  const type = res.headers.get('content-type');

  // images / fonts / media / archives have no readable body — surface that instead of
  // handing binary bytes to the HTML parser (and falling through to the next provider)
  if (isNonDocumentContentType(type)) {
    throw new UnsupportedContentError(`URL points to non-document content (${type})`);
  }

  // A PDF has readable text, but only a PDF-capable crawler can extract it. Skip so
  // the next crawler gets a turn: fed to the HTML parser, the raw bytes stall the
  // event loop for tens of seconds and come back as binary noise.
  if (type?.split(';')[0].trim().toLowerCase() === 'application/pdf') return;

  if (type?.includes('application/json')) {
    let content: string;

    try {
      const json = await res.clone().json();
      content = JSON.stringify(json, null, 2);
    } catch {
      content = await res.text();
    }

    return {
      content,
      contentType: 'json',
      length: content.length,
      url,
    } satisfies CrawlSuccessResult;
  }

  try {
    const html = await res.text();

    // Binary files are often served as text/html or with no Content-Type. Real pages
    // never contain NUL characters, so treat such a body like the PDF case above.
    if (html.startsWith('%PDF-') || html.includes('\u0000')) return;

    // Off the request thread and time-limited: a pathological page fails like any parse error.
    const result = await parseHtmlToMarkdown(html, { filterOptions, url });

    assertNotChallengePage(result);

    // if the content is empty or too short, just return
    if (!result.content || result.content.length < 100) {
      return;
    }

    // just return
    return {
      content: result.content,
      contentType: 'text',
      description: result?.description,
      length: result.length,
      siteName: result?.siteName,
      title: result?.title,
      url,
    } satisfies CrawlSuccessResult;
  } catch (error) {
    if (error instanceof BlockedPageError) throw error;

    console.error('[naive]', error);
  }

  return;
};

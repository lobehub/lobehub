import qs from 'query-string';
import urlJoin from 'url-join';

import type { CrawlImpl, CrawlSuccessResult } from '../type';
import { assertNotChallengePage } from '../utils/challengePage';
import { CrawlerNotConfiguredError, PageNotFoundError, toFetchError } from '../utils/errorType';
import { parseHtmlToMarkdown } from '../utils/parseHtmlToMarkdown';
import { createHTTPStatusError } from '../utils/response';
import { DEFAULT_TIMEOUT, withTimeout } from '../utils/withTimeout';

const BASE_URL = process.env.BROWSERLESS_URL ?? 'https://chrome.browserless.io';
// Allowed file types: html, css, js, json, xml, webmanifest, txt, md
const REJECT_REQUEST_PATTERN =
  '.*\\.(?!(html|css|js|json|xml|webmanifest|txt|md)(\\?|#|$))[\\w-]+(?:[\\?#].*)?$';
const REJECT_REQUEST_REGEX = new RegExp(REJECT_REQUEST_PATTERN);
const BROWSERLESS_TOKEN = process.env.BROWSERLESS_TOKEN;

const BROWSERLESS_BLOCK_ADS = process.env.BROWSERLESS_BLOCK_ADS === '1';
const BROWSERLESS_STEALTH_MODE = process.env.BROWSERLESS_STEALTH_MODE === '1';

/**
 * Browserless applies `rejectRequestPattern` to every request, including the page navigation
 * itself, so a page URL that looks like a file (`.htm`, `.shtml`, `/tag/v2.1.349`) would be
 * aborted before it loads. Only send the pattern when it cannot match the page URL.
 */
const canRejectSubresources = (url: string) => {
  let href = url;
  try {
    // Match the URL the browser requests: normalized (`https://a.com` -> `https://a.com/`), no hash
    const parsed = new URL(url);
    parsed.hash = '';
    href = parsed.href;
  } catch {
    // keep the raw URL
  }

  return !REJECT_REQUEST_REGEX.test(href);
};

export const browserless: CrawlImpl = async (url, { filterOptions }) => {
  if (!process.env.BROWSERLESS_URL && !process.env.BROWSERLESS_TOKEN) {
    throw new CrawlerNotConfiguredError('browserless');
  }

  const input = {
    gotoOptions: { waitUntil: 'networkidle2' },
    ...(canRejectSubresources(url) && { rejectRequestPattern: [REJECT_REQUEST_PATTERN] }),
    url,
  };

  let res: Response;

  try {
    res = await withTimeout(
      (signal) =>
        fetch(
          qs.stringifyUrl({
            query: {
              blockAds: BROWSERLESS_BLOCK_ADS,
              launch: JSON.stringify({ stealth: BROWSERLESS_STEALTH_MODE }),
              token: BROWSERLESS_TOKEN,
            },
            url: urlJoin(BASE_URL, '/content'),
          }),
          {
            body: JSON.stringify(input),
            headers: {
              'Content-Type': 'application/json',
            },
            method: 'POST',
            signal,
          },
        ),
      DEFAULT_TIMEOUT,
    );
  } catch (e) {
    throw toFetchError(e);
  }

  if (!res.ok) {
    if (res.status === 404) {
      throw new PageNotFoundError(res.statusText);
    }

    throw await createHTTPStatusError(res, 'Browserless');
  }

  const html = await res.text();
  const result = await parseHtmlToMarkdown(html, { filterOptions, url });

  assertNotChallengePage(result);

  if (!!result.content && result.content.length > 100 && result.title) {
    return {
      content: result.content,
      contentType: 'text',
      description: result?.description,
      length: result.length,
      siteName: result?.siteName,
      title: result?.title,
      url,
    } satisfies CrawlSuccessResult;
  }

  return;
};

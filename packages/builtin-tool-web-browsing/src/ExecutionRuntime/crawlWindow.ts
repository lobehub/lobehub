import {
  type CrawlErrorItem,
  type CrawlResultItem,
  crawlResultsPrompt,
  escapeXmlAttr,
  escapeXmlContent,
} from '@lobechat/prompts';
import { appendTextWindowNotice, sliceHead, sliceTextWindow } from '@lobechat/prompts/textWindow';
import type { CrawlUniformResult } from '@lobechat/types';

import { CRAWL_CONTENT_LIMITED_COUNT } from '../const';
import { compactWebMarkdown } from './compactWebMarkdown';

// Size the escaped representation, but slice the original so neither entities nor surrogate pairs split.
const xmlHead = (text: string, limit: number, escape = escapeXmlContent): string => {
  let high = Math.min(text.length, limit);
  if (escape(text.slice(0, high)).length <= limit) return sliceHead(text, high);
  let low = 0;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (escape(text.slice(0, mid)).length <= limit) low = mid;
    else high = mid - 1;
  }
  return sliceHead(text, low);
};

const pageWindow = (
  data: CrawlResultItem,
  index: number,
  budget: number,
  offset: number,
  canContinue: boolean,
) => {
  // A long signed URL must never become a different, truncated URL. The call has the original.
  const source = data.url;
  const fieldLimit = Math.floor(budget / 6);
  const inline =
    escapeXmlAttr(source).length <= fieldLimit &&
    escapeXmlContent(JSON.stringify(source)).length <= fieldLimit;
  const url = inline ? source : `input URL #${index + 1}`;
  const page: CrawlResultItem = { ...data, url };
  const text = data.content ?? '';
  if (page.title) page.title = xmlHead(page.title, fieldLimit, escapeXmlAttr);
  if (page.description) page.description = xmlHead(page.description, fieldLimit, escapeXmlAttr);

  const continueFrom = canContinue
    ? (line: number) =>
        `call crawlSinglePage with ${inline ? `url=${JSON.stringify(url)}` : url} and offset=${line}`
    : undefined;
  // Charge each item for a full XML envelope. Joining items only removes duplicate wrappers.
  const overhead = crawlResultsPrompt([{ ...page, content: 'x' }]).length - 1;
  const available = budget - overhead;
  let window = sliceTextWindow(text, { maxChars: available, offset });
  if (window.truncated || escapeXmlContent(window.content).length > available) {
    // Leave room for the longest cut-line notice, including the URL in the next call.
    const reserve = 256 + escapeXmlContent(continueFrom?.(window.totalLines)).length;
    const head = xmlHead(window.content, available - reserve);
    if (head.length < window.content.length) {
      window = sliceTextWindow(text, { maxChars: head.length, offset });
    }
  }
  return { continueFrom, page, window };
};

export const crawlWindow = (
  { data, originalUrl }: CrawlUniformResult,
  index: number,
  budget: number,
  offset: number,
  canContinue: boolean,
): CrawlResultItem | CrawlErrorItem => {
  const url = data.url || originalUrl;
  if ('errorMessage' in data) {
    const limit = Math.floor(budget / 5);
    return {
      content: xmlHead(data.content ?? '', limit),
      errorMessage: xmlHead(data.errorMessage ?? '', limit, escapeXmlAttr),
      errorType: xmlHead(data.errorType ?? 'CrawlError', limit, escapeXmlAttr),
      url: escapeXmlAttr(url).length <= limit ? url : `input URL #${index + 1}`,
    };
  }

  const original = { ...data, url };
  const { continueFrom, page, window } = pageWindow(original, index, budget, offset, canContinue);

  // Even a single-page window can cut a recoverable line after an escape-heavy prefix.
  let continueMaxChars: number | undefined;
  const cut = window.cutLine;
  if (
    canContinue &&
    cut &&
    cut.totalChars <= CRAWL_CONTENT_LIMITED_COUNT &&
    (budget < CRAWL_CONTENT_LIMITED_COUNT || cut.line > offset)
  ) {
    const single = pageWindow(original, 0, CRAWL_CONTENT_LIMITED_COUNT, cut.line, true);
    if (single.window.cutLine?.line !== cut.line) continueMaxChars = cut.totalChars;
  }

  // A continuation may start inside a fenced example without its opening delimiter.
  if (
    page.contentType !== 'json' &&
    !(offset > 1 && /^ {0,3}(?:```|~~~)/m.test(data.content ?? ''))
  ) {
    window.content = compactWebMarkdown(window.content);
  }
  page.content = appendTextWindowNotice(window, { continueFrom, continueMaxChars });
  return page;
};

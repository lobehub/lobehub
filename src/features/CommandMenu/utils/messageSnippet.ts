import dayjs from 'dayjs';

import { findFoldedMatches } from '@/utils/findInDom';
import { markdownToTxt } from '@/utils/markdownToTxt';

const MAX_SNIPPET_TERMS = 16;
const DEFAULT_SNIPPET_MAX_LENGTH = 160;
const DEFAULT_SNIPPET_LEAD = 45;

const splitTerms = (query: string) =>
  [
    ...new Set(
      query
        .toLowerCase()
        .replaceAll('-', ' ')
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, MAX_SNIPPET_TERMS),
    ),
  ].sort((left, right) => right.length - left.length);

const sliceWithEllipsis = (text: string, start: number, maxLength: number) => {
  const end = Math.min(text.length, start + maxLength);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return `${prefix}${text.slice(start, end).trim()}${suffix}`;
};

/**
 * Produces a match-centered plain-text snippet for message search results so
 * hits buried past character 200 are immediately readable inside the row.
 */
export const buildMessageSearchSnippet = (
  content: string,
  query: string,
  maxLength: number = DEFAULT_SNIPPET_MAX_LENGTH,
): string => {
  if (!content) return '';

  const text = markdownToTxt(content).replaceAll(/\s+/g, ' ').trim();
  if (!text) return '';
  if (text.length <= maxLength) return text;

  const terms = splitTerms(query);
  let firstMatch = -1;
  for (const term of terms) {
    const matches = findFoldedMatches(text, term);
    if (matches.length > 0 && (firstMatch === -1 || matches[0][0] < firstMatch)) {
      firstMatch = matches[0][0];
    }
  }

  const lead = Math.min(DEFAULT_SNIPPET_LEAD, Math.floor(maxLength / 3));
  if (firstMatch <= lead) return sliceWithEllipsis(text, 0, maxLength);

  let start = firstMatch - lead;
  const wordBreak = text.slice(start, firstMatch).search(/\s/);
  if (wordBreak !== -1) start += wordBreak + 1;

  return sliceWithEllipsis(text, start, maxLength);
};

/** Compact timestamp formatter aligned to user scan habits inside search rows. */
export const formatSearchResultDate = (
  date: Date | number | string,
  now: Date = new Date(),
): string => {
  const target = dayjs(date);
  const current = dayjs(now);
  if (!target.isValid()) return '';
  if (target.isSame(current, 'day')) return target.format('HH:mm');
  if (target.isSame(current, 'year')) return target.format('MMM D');
  return target.format('MMM D, YYYY');
};

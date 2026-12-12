import type { ReactNode } from 'react';
import { createElement } from 'react';

/**
 * Inline Markdown for one line of text, as the chat card's DataTable reads it: `code`,
 * **bold**, ~~strike~~ and [text](https://…). Anything else stays exactly as written, so a file
 * name with an underscore or a price with an asterisk is never reformatted, and a link that is
 * not https stays plain text.
 */
const INLINE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\[[^\]\n]+\]\(https:\/\/[^\s)]+\))/g;
const LINK = /^\[([^\]\n]+)\]\((https:\/\/[^\s)]+)\)$/;
const HTTPS = /^https:\/\/\S+$/;

const isWrapped = (part: string, mark: string) =>
  part.length > mark.length * 2 && part.startsWith(mark) && part.endsWith(mark);

export const safeHttps = (value: unknown) =>
  typeof value === 'string' && HTTPS.test(value.trim()) ? value.trim() : undefined;

export const linkElement = (href: string, label: ReactNode, key?: number) =>
  createElement('a', { href, key, rel: 'noopener noreferrer', target: '_blank' }, label);

/** The text a reader sees, without the Markdown punctuation: for sorting and sizing a column. */
export const inlinePlainText = (text: string) =>
  text
    .split(INLINE)
    .map((part) => {
      const link = LINK.exec(part);
      if (link) return link[1];
      if (isWrapped(part, '`')) return part.slice(1, -1);
      if (isWrapped(part, '**') || isWrapped(part, '~~')) return part.slice(2, -2);
      return part;
    })
    .join('');

/** A single-line text slot as React nodes; text without any Markdown comes back as the string. */
export const inlineMarkdown = (text: string): ReactNode => {
  const parts = text.split(INLINE);
  if (parts.length === 1) return text;

  let at = 0;
  // split() leaves an empty string before a match at the start and after one at the end.
  return parts.filter(Boolean).map((part) => {
    // Keyed by where the part starts in the text: stable, and unique even when parts repeat.
    const key = at;
    at += part.length;
    if (isWrapped(part, '`')) return createElement('code', { key }, part.slice(1, -1));
    const link = LINK.exec(part);
    if (link) return linkElement(link[2], link[1], key);
    if (isWrapped(part, '**'))
      return createElement('strong', { key, style: { fontWeight: 600 } }, part.slice(2, -2));
    if (isWrapped(part, '~~')) return createElement('del', { key }, part.slice(2, -2));
    return part;
  });
};

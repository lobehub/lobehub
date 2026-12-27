import { sliceHead } from '@lobechat/prompts/textWindow';

// Keep the prompt's escaping intact, including when the cutoff lands inside &amp; etc.
const xmlHead = (text: string, limit: number) => {
  if (limit <= 0) return '';
  if (text.length <= limit) return text;
  return `${sliceHead(text, limit - 1).replace(/&[a-z]*$/, '')}…`;
};

/**
 * searchResultsPrompt and crawlResultsPrompt escape `<` in both attributes and text.
 * Read their flat elements from the delivered prompt, never pluginState: the latter
 * can include extra search hits and page text outside the requested window.
 * A zero body allowance keeps all sources; 'errors' keeps only failures and guidance.
 */
export const webResultExcerpt = (content: string, keep: number | 'errors', notice: string) => {
  let remaining = keep === 'errors' ? 0 : keep;
  const root = /^<(searchResults|crawlResults)>/.exec(content)?.[1];
  if (!root) return remaining ? `${sliceHead(content, remaining)}\n${notice}` : notice;

  const lines: string[] = [];
  for (const [, tag, attrs, text] of content.matchAll(
    /<(item|page|error|guidance)\b([^<>]*)>([^<]*)/g,
  )) {
    const success = tag === 'item' || tag === 'page';
    if (success && keep === 'errors') continue;

    // Keep only source and failure fields. Titles, descriptions and thumbnails
    // can dwarf even the page body, and error messages can echo arbitrary input.
    let fields = '';
    for (const [, key, value] of attrs.matchAll(/ (url|errorType|errorMessage)="([^"]*)"/g)) {
      fields += ` ${key}="${key === 'url' ? value : xmlHead(value, 256)}"`;
    }
    const body = attrs.endsWith('/') ? '' : xmlHead(text, success ? remaining : 512);
    if (success) remaining -= body.length;
    lines.push(body ? `<${tag}${fields}>${body}</${tag}>` : `<${tag}${fields} />`);
  }

  // Older results can have plain text directly inside the wrapper.
  if (!lines.length) {
    if (!remaining) return notice;
    lines.push(xmlHead(content.slice(root.length + 2).split('<', 1)[0], remaining));
  }
  return `<${root}>\n${lines.join('\n')}\n${notice}\n</${root}>`;
};

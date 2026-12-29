import { stripImageRefs } from '@lobechat/const/imageRef';
import { remark } from 'remark';
import remarkGfm from 'remark-gfm';

/**
 * Parses with the real markdown grammar, so brackets inside inline code or plain text are
 * never mistaken for link syntax the way a regex-based stripper does.
 */
const parser = remark().use(remarkGfm).freeze();

/** Containers whose children are blocks: one blank line between them. */
const BLOCK_SEPARATOR = '\n\n';

const HTML_TAG = /<[^>]*>/g;

/** The mdast fields this conversion reads. */
interface MdNode {
  alt?: string | null;
  children?: MdNode[];
  type: string;
  value?: string;
}

const joinChildren = (node: MdNode, separator: string): string =>
  (node.children ?? []).map(nodeToText).filter(Boolean).join(separator);

const nodeToText = (node: MdNode): string => {
  switch (node.type) {
    case 'text':
    case 'inlineCode':
    case 'code': {
      return node.value ?? '';
    }
    case 'html': {
      return (node.value ?? '').replaceAll(HTML_TAG, '');
    }
    case 'image':
    case 'imageReference': {
      return node.alt ?? '';
    }
    case 'break': {
      return '\n';
    }
    case 'list': {
      return joinChildren(node, '\n');
    }
    case 'listItem': {
      return joinChildren(node, '\n');
    }
    case 'table': {
      return joinChildren(node, '\n');
    }
    case 'tableRow': {
      return joinChildren(node, ' | ');
    }
    case 'root':
    case 'blockquote': {
      return joinChildren(node, BLOCK_SEPARATOR);
    }
    // Syntax with no readable text of its own.
    case 'definition':
    case 'footnoteDefinition':
    case 'footnoteReference':
    case 'thematicBreak':
    case 'yaml': {
      return '';
    }
    default: {
      // Inline containers (paragraph, heading, emphasis, strong, delete, link, …): keep the text.
      return joinChildren(node, '');
    }
  }
};

/**
 * Lists re-render the same previews over and over and parsing costs ~1ms per KB,
 * so recent results are kept (least recently used dropped first).
 */
const CACHE_SIZE = 500;
const cache = new Map<string, string>();

const convert = (markdown: string): string => {
  try {
    return nodeToText(parser.parse(markdown) as MdNode).trimEnd();
  } catch {
    // Best-effort: fall back to raw input when parsing fails.
    return markdown;
  }
};

/**
 * Convert markdown into plain text, e.g. for notification bodies and previews.
 */
export const markdownToTxt = (markdown: string): string => {
  if (!markdown) return '';

  const cached = cache.get(markdown);
  if (cached !== undefined) {
    cache.delete(markdown);
    cache.set(markdown, cached);
    return cached;
  }

  const text = convert(markdown);
  cache.set(markdown, text);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return text;
};

/**
 * Plain text of a user prompt for a topic title. Inline image references such as `[Image #1]`
 * point at attachments and say nothing about the topic, so they are left out.
 */
export const toTitleText = (prompt: string): string => markdownToTxt(stripImageRefs(prompt)).trim();

export default markdownToTxt;

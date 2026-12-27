import type { ModifyOperation } from './types';

const TAG_PATTERN = /<(\/?)([a-z][\w-]*)(\s[^<>]*)?>/gi;
const ID_ATTRIBUTE = /\bid="([^"]+)"/;
const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&apos;': "'",
  '&gt;': '>',
  '&lt;': '<',
  '&quot;': '"',
};
/** Shorter fragments are as likely a mistyped id as a quote from the document. */
const MIN_QUOTE_LENGTH = 4;
const MAX_LISTED_BLOCKS = 5;

export interface LiteXMLTextNode {
  id: string;
  tag: string;
}

const normalizeText = (text: string) =>
  text
    .replaceAll(/&(?:amp|apos|gt|lt|quot);/g, (entity) => ENTITIES[entity])
    .replaceAll(/\s+/g, ' ')
    .trim();

interface TextBlock extends LiteXMLTextNode {
  /** Ids of the blocks around it. */
  ancestorIds: string[];
  text: string;
}

/** Every block of the document with the text in it. A span is part of its block. */
const collectBlocks = (litexml: string) => {
  const blocks: TextBlock[] = [];
  const open: { id?: string; tag: string; text: string }[] = [];
  let cursor = 0;

  for (const match of litexml.matchAll(TAG_PATTERN)) {
    const [raw, closing, tag, attributes = ''] = match;
    const text = litexml.slice(cursor, match.index);
    cursor = match.index + raw.length;
    // Whitespace between blocks is indentation.
    if (text.trim()) for (const node of open) node.text += text;

    if (!closing) {
      if (!attributes.endsWith('/'))
        open.push({ id: attributes.match(ID_ATTRIBUTE)?.[1], tag: tag.toLowerCase(), text: '' });
      continue;
    }

    const node = open.pop();
    if (!node?.id || node.tag === 'span') continue;
    blocks.push({
      ancestorIds: open.flatMap(({ id }) => id ?? []),
      id: node.id,
      tag: node.tag,
      text: normalizeText(node.text),
    });
  }

  return blocks;
};

/**
 * The innermost blocks a caller means when it passes their text where an id belongs. A block
 * whose whole text is the quote wins over one that only contains it.
 */
export const findBlocksByText = (litexml: string, quote: string): LiteXMLTextNode[] => {
  const text = normalizeText(quote.replace(/^\s*(?:#{1,6}|[-*+]|\d+\.)\s+/, ''));
  if (text.length < MIN_QUOTE_LENGTH) return [];

  const blocks = collectBlocks(litexml);
  const exact = blocks.filter((block) => block.text === text);
  const matches = exact.length > 0 ? exact : blocks.filter((block) => block.text.includes(text));

  return matches
    .filter(({ id }) => !matches.some(({ ancestorIds }) => ancestorIds.includes(id)))
    .map(({ id, tag }) => ({ id, tag }));
};

/**
 * An insert anchored on a quote instead of an id, pointed at the block with that text. Only when
 * a single block has it: an insert next to the block it quotes loses nothing, while guessing
 * what to replace or remove could.
 */
export const anchorInsertByText = (
  operation: ModifyOperation,
  litexml: string,
  ids: ReadonlySet<string>,
): ModifyOperation => {
  if (operation.action !== 'insert') return operation;
  const before = 'beforeId' in operation;
  const anchor = before ? operation.beforeId : operation.afterId;
  if (anchor === 'root' || ids.has(anchor)) return operation;

  const [block, ...others] = findBlocksByText(litexml, anchor);
  if (!block || others.length > 0) return operation;
  return before ? { ...operation, beforeId: block.id } : { ...operation, afterId: block.id };
};

/** The ids behind the quotes among `missingIds`, for an error the caller can act on. */
export const describeQuotedIds = (
  missingIds: readonly (string | undefined)[],
  litexml: string,
): string | undefined => {
  const hints = missingIds.flatMap((quote) => {
    const blocks = quote ? findBlocksByText(litexml, quote).slice(0, MAX_LISTED_BLOCKS) : [];
    if (blocks.length === 0) return [];
    return `"${quote}" is text, not an id; it is in ${blocks.map(({ id, tag }) => `<${tag} id="${id}">`).join(', ')}`;
  });

  return hints.length > 0 ? hints.join('; ') : undefined;
};

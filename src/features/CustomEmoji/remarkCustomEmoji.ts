import type { Plugin } from 'unified';
import { SKIP, visit } from 'unist-util-visit';

import { isCustomEmojiToken, splitCustomEmoji } from './token';

/** Element name the Markdown renderer maps to a custom emoji. */
export const CUSTOM_EMOJI_TAG = 'custom-emoji';

interface EmojiNode {
  children: [];
  data: {
    hName: typeof CUSTOM_EMOJI_TAG;
    hProperties: { emojiId?: string; name: string; size?: 'large' | 'single' };
  };
  type: 'customEmoji';
}

const isEmojiNode = (node: unknown): node is EmojiNode =>
  (node as { type?: string }).type === 'customEmoji';

/** The emojis of a paragraph that holds nothing else besides spaces and line breaks. */
const emojisAlone = (node: any): EmojiNode[] => {
  const emojis = node.children.filter(isEmojiNode);
  const alone = node.children.every(
    (child: any) =>
      isEmojiNode(child) ||
      child.type === 'break' ||
      (child.type === 'text' && !child.value.trim()),
  );
  return alone ? emojis : [];
};

const LESS_THAN = 60;
const GREATER_THAN = 62;

/**
 * Micromark construct that reads a whole token as plain text, so nothing inside it is Markdown: the
 * underscores of `<:_foo_:emj_…>` would otherwise become emphasis and split it.
 */
const tokenAsText = {
  name: 'customEmojiToken',
  tokenize(effects: any, ok: any, nok: any) {
    let text = '';
    const end = (code: number | null) => {
      if (!isCustomEmojiToken(text)) return nok(code);
      effects.exit('data');
      return ok(code);
    };
    const inside = (code: number | null): any => {
      // Line endings and tabs are negative codes; no token holds a space or another `<`.
      if (code === null) return end(code);
      if (code <= 32 || (code === LESS_THAN && text)) return nok(code);
      effects.consume(code);
      text += String.fromCharCode(code);
      return code === GREATER_THAN ? end : inside;
    };
    return (code: number) => {
      effects.enter('data');
      return inside(code);
    };
  },
};

const transform = (tree: any) => {
  visit(tree, 'text', (node: any, index, parent: any) => {
    if (!parent || index === undefined) return;
    const parts = splitCustomEmoji(node.value);
    if (parts.every((part) => typeof part === 'string')) return;
    const children = parts.map((part) =>
      typeof part === 'string'
        ? { type: 'text', value: part }
        : ({
            children: [],
            data: { hName: CUSTOM_EMOJI_TAG, hProperties: { emojiId: part.id, name: part.name } },
            type: 'customEmoji',
          } satisfies EmojiNode),
    );
    parent.children.splice(index, 1, ...children);
    return [SKIP, index + children.length];
  });
  visit(tree, 'paragraph', (node: any) => {
    const emojis = emojisAlone(node);
    for (const emoji of emojis)
      emoji.data.hProperties.size = emojis.length === 1 ? 'single' : 'large';
  });
};

/**
 * Turns `<:name:emj_…>` tokens into custom emoji. They are read as plain text, so only text nodes
 * carry them; code stays literal.
 * A paragraph of only custom emoji shows them large, and one of just one emoji twice that size.
 */
export const remarkCustomEmoji: Plugin<[], any> = function () {
  const data = this.data() as { micromarkExtensions?: unknown[] };
  (data.micromarkExtensions ??= []).push({ text: { [LESS_THAN]: tokenAsText } });

  return transform;
};

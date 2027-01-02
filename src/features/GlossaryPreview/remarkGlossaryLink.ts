import type { Plugin } from 'unified';
import { SKIP, visit } from 'unist-util-visit';

import { GLOSSARY_LINK_TAG, parseGlossaryLinkInner, splitGlossaryTerms } from './token';

interface GlossaryTermNode {
  children: [];
  data: {
    hName: typeof GLOSSARY_LINK_TAG;
    hProperties: { display?: string; term: string };
  };
  type: 'glossaryTerm';
}

const LEFT_BRACKET = 91; // '['
const RIGHT_BRACKET = 93; // ']'
const LINE_FEED = 10;
const CARRIAGE_RETURN = 13;

/**
 * Micromark text construct that reads `[[...]]` as raw text data before inline emphasis or link
 * parsing runs, so terms containing `_`, `*`, or `-` (like `post_training`) are never split.
 */
const wikilinkAsText = {
  name: 'glossaryWikiLink',
  tokenize(effects: any, ok: any, nok: any) {
    let inner = '';
    let closingBrackets = 0;

    const afterSecondOpen = (code: number | null): any => {
      if (
        code === null ||
        code === LINE_FEED ||
        code === CARRIAGE_RETURN ||
        code === LEFT_BRACKET
      ) {
        return nok(code);
      }
      if (code === RIGHT_BRACKET) {
        closingBrackets += 1;
        effects.consume(code);
        if (closingBrackets === 2) {
          if (!parseGlossaryLinkInner(inner)) return nok(code);
          effects.exit('data');
          return ok;
        }
        return afterSecondOpen;
      }
      if (closingBrackets > 0) return nok(code);
      if (inner.length >= 160) return nok(code);
      inner += String.fromCharCode(code);
      effects.consume(code);
      return afterSecondOpen;
    };

    const secondOpen = (code: number | null) => {
      if (code !== LEFT_BRACKET) return nok(code);
      effects.consume(code);
      return afterSecondOpen;
    };

    return (code: number | null) => {
      if (code !== LEFT_BRACKET) return nok(code);
      effects.enter('data');
      effects.consume(code);
      return secondOpen;
    };
  },
};

const SKIP_PARENT_TYPES = new Set(['code', 'inlineCode', 'link', 'linkReference']);

const transform = (tree: any) => {
  visit(tree, 'text', (node: any, index, parent: any) => {
    if (!parent || index === undefined || SKIP_PARENT_TYPES.has(parent.type)) return;
    if (typeof node.value !== 'string' || !node.value.includes('[[')) return;

    const parts = splitGlossaryTerms(node.value);
    if (parts.every((part) => typeof part === 'string')) return;

    const children = parts.map((part) =>
      typeof part === 'string'
        ? { type: 'text', value: part }
        : ({
            children: [],
            data: {
              hName: GLOSSARY_LINK_TAG,
              hProperties: {
                ...(part.display ? { display: part.display } : {}),
                term: part.term,
              },
            },
            type: 'glossaryTerm',
          } satisfies GlossaryTermNode),
    );

    parent.children.splice(index, 1, ...children);
    return [SKIP, index + children.length];
  });
};

/**
 * Remark plugin turning `[[term]]` and `[[term|label]]` into `<glossary-term>` elements.
 * Code blocks, inline code, and existing markdown links stay untouched.
 */
export const remarkGlossaryLink: Plugin<[], any> = function () {
  const data = this.data() as { micromarkExtensions?: unknown[] };
  (data.micromarkExtensions ??= []).push({ text: { [LEFT_BRACKET]: wikilinkAsText } });

  return transform;
};

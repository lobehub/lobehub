// oxlint-disable-next-line stylex-migration/no-emotion-styles -- list markers live in editor content DOM no prop reaches
import { createStaticStyles } from '@lobehub/ui';

import { LIST_HEADING_ATTRIBUTE } from './RichListPlugin';

// A bullet item's marker at a given nesting depth. Lexical nests a list inside a
// `.editor_listItemNested` item; items holding only a nested list, and check
// list items, draw no bullet. `ul` outranks @lobehub/editor's own `-` marker rule.
const bullet = (depth: number) =>
  `${'.editor_listItemNested '.repeat(depth)}ul.editor_listUnordered > .editor_listItem:not(:has(ul), [role='checkbox'])::before`;

type ListHeadingLevel = 'h1' | 'h2' | 'h3' | 'h4';

interface HeadingScale {
  fontSize: string;
  lineHeight: number;
  /** Space above, in multiples of the body font size. */
  marginTop: number;
}

// @lobehub/editor's document heading scale (plugins/common/react/documentLayout.ts),
// which does not export it: panel below a 720px editor, article from 720px or on
// a phone viewport. Restated so a list item styled as a heading matches the real
// heading of its level; update it with the editor when that scale changes.
const PANEL_HEADINGS: Record<ListHeadingLevel, HeadingScale> = {
  h1: { fontSize: '1.7143em', lineHeight: 1.35, marginTop: 2.5714 },
  h2: { fontSize: '1.4286em', lineHeight: 1.4, marginTop: 2.5714 },
  h3: { fontSize: '1.2143em', lineHeight: 1.45, marginTop: 1.7143 },
  h4: { fontSize: '1em', lineHeight: 1.5, marginTop: 1.4286 },
};

const ARTICLE_HEADINGS: Record<ListHeadingLevel, HeadingScale> = {
  h1: { fontSize: '1.875em', lineHeight: 1.2667, marginTop: 2.5 },
  h2: { fontSize: '1.5em', lineHeight: 1.3333, marginTop: 2.2 },
  h3: { fontSize: '1.25em', lineHeight: 1.4, marginTop: 2 },
  h4: { fontSize: '1.0625em', lineHeight: 1.5294, marginTop: 1.8 },
};

const ARTICLE_QUERIES = [
  '@container lobe-editor-document (min-width: 720px)',
  '@media (max-width: 640px)',
];

const listHeadingScaleCss = (scale: Record<ListHeadingLevel, HeadingScale>) =>
  Object.entries(scale)
    .map(
      ([level, heading]) => `.editor_listItem[${LIST_HEADING_ATTRIBUTE}='${level}'] {
  margin-block-start: calc(${heading.marginTop} * var(--lobe-markdown-font-size));
  font-size: ${heading.fontSize};
  line-height: ${heading.lineHeight};
}`,
    )
    .join('\n');

// Notion-style list markers in the theme color: a solid disc, then a hollow
// circle, then a square, repeating with depth; ordered list numbers match.
// A text color applied to the item still colors its marker.
export const listMarkerStyles = createStaticStyles(({ css, cssVar }) => {
  // Resolved on the item itself, where Lexical sets `--listitem-marker-color`.
  const markerColor = `var(--listitem-marker-color, ${cssVar.colorPrimary})`;
  const markerSize = '0.375em';

  return {
    content: css`
      ol.editor_listOrdered > .editor_listItem::marker {
        color: ${markerColor};
      }

      ${bullet(0)}, ${bullet(3)} {
        content: '';

        display: inline-block;

        box-sizing: border-box;
        width: ${markerSize};
        height: ${markerSize};
        margin-inline: -0.9em calc(0.9em - ${markerSize});
        border-radius: 50%;

        vertical-align: middle;

        opacity: 1;
        background: ${markerColor};
      }

      ${bullet(1)}, ${bullet(4)} {
        border: 0.09em solid ${markerColor};
        background: transparent;
      }

      ${bullet(2)}, ${bullet(5)} {
        border: none;
        border-radius: 0.06em;
        background: ${markerColor};
      }

      /* A list item styled as a heading takes the document heading scale of its
         level; its marker scales with it. */
      .editor_listItem[${LIST_HEADING_ATTRIBUTE}] {
        /* Indent by the body font, so heading items line up with plain ones. */
        margin-inline-start: var(--lobe-markdown-font-size);
        font-weight: 600;
      }

      .editor_listItem[${LIST_HEADING_ATTRIBUTE}='h1'] {
        font-weight: 700;
        letter-spacing: -0.015em;
      }

      .editor_listItem[${LIST_HEADING_ATTRIBUTE}='h2'] {
        font-weight: 650;
        letter-spacing: -0.01em;
      }

      ${listHeadingScaleCss(PANEL_HEADINGS)}

      ${ARTICLE_QUERIES.map((query) => `${query} {\n${listHeadingScaleCss(ARTICLE_HEADINGS)}\n}`).join('\n')}
    `,
  };
});

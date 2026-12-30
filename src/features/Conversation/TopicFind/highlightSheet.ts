import { cssVar as lobeCssVar } from '@lobehub/ui';

import { TOPIC_SEARCH_HIGHLIGHT } from './conversationHighlights';

/**
 * `::highlight()` is a document-level pseudo-element, so it cannot be a scoped
 * StyleX rule. React hoists and dedupes this sheet by its `href`.
 * `colorShadow` resolves to `#000` in both light and dark modes (matching `@lobehub/ui`'s `::selection`) because there is no non-legacy always-dark text token.
 */
export const TOPIC_SEARCH_HIGHLIGHT_SHEET = `
::highlight(${TOPIC_SEARCH_HIGHLIGHT.all}) { background-color: ${lobeCssVar.yellow8}; color: ${lobeCssVar.colorShadow}; }
::highlight(${TOPIC_SEARCH_HIGHLIGHT.active}) { background-color: ${lobeCssVar.colorWarning}; color: ${lobeCssVar.colorShadow}; }
::highlight(${TOPIC_SEARCH_HIGHLIGHT.flash}) { background-color: ${lobeCssVar.yellow9}; color: ${lobeCssVar.colorShadow}; }
`;

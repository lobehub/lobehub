import { cssVar as lobeCssVar } from '@lobehub/ui';

import { TOPIC_SEARCH_HIGHLIGHT } from './conversationHighlights';

/**
 * `::highlight()` is a document-level pseudo-element, so it cannot be a scoped
 * StyleX rule. React hoists and dedupes this sheet by its `href`.
 */
export const TOPIC_SEARCH_HIGHLIGHT_SHEET = `
::highlight(${TOPIC_SEARCH_HIGHLIGHT.all}) { background-color: ${lobeCssVar.colorWarningBgHover}; color: ${lobeCssVar.colorText}; }
::highlight(${TOPIC_SEARCH_HIGHLIGHT.active}) { background-color: ${lobeCssVar.colorWarningBorder}; color: ${lobeCssVar.colorText}; }
`;

'use client';

// oxlint-disable-next-line stylex-migration/no-emotion-styles -- ::highlight() is document-level, no element to class
import { createGlobalStyle, cssVar } from '@lobehub/ui';

import { ANNOTATION_HIGHLIGHT } from './highlights';

const AnnotationHighlightStyle = createGlobalStyle`
  ::highlight(${ANNOTATION_HIGHLIGHT.all}) {
    text-decoration: underline;
    text-decoration-color: ${cssVar.colorWarning};
    text-decoration-thickness: 2px;
    text-underline-offset: 3px;

    background-color: ${cssVar.colorWarningBg};
  }

  ::highlight(${ANNOTATION_HIGHLIGHT.active}) {
    text-decoration: underline;
    text-decoration-color: ${cssVar.colorWarningActive};
    text-decoration-thickness: 2px;
    text-underline-offset: 3px;

    background-color: ${cssVar.colorWarningBorder};
  }
`;

export default AnnotationHighlightStyle;

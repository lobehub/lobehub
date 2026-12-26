import { genFontFamily } from '@lobehub/ui';
import { type CSSProperties, useMemo } from 'react';

import { useDocumentStore } from '@/store/document';
import { editorSelectors } from '@/store/document/slices/editor';
import { useGlobalStore } from '@/store/global';
import { globalGeneralSelectors } from '@/store/global/selectors';

import { usePageEditorStore } from '../store';
import { detectContentLang } from './detectContentLang';
import { PUNCTUATION_FONT_FAMILY, registerPunctuationFont } from './punctuationFont';

export interface PageContentTypography {
  lang?: string;
  style?: CSSProperties;
}

/**
 * The language and font stack of the page's own text, from what it is written
 * in rather than the reader's interface language, so one page reads the same
 * for every member. A font the user or the deployment chose
 * (`--lobe-font-family-user`, set by AppTheme) still wins; Chinese pages put
 * the full-width punctuation face in front either way.
 */
export const usePageContentTypography = (): PageContentTypography => {
  const documentId = usePageEditorStore((s) => s.documentId);
  const title = usePageEditorStore((s) => s.title);
  const content = useDocumentStore((s) =>
    documentId ? editorSelectors.content(documentId)(s) : '',
  );
  const uiLocale = useGlobalStore(globalGeneralSelectors.currentLanguage);

  const lang = useMemo(
    () => detectContentLang(`${title ?? ''}\n${content}`, uiLocale),
    [title, content, uiLocale],
  );

  return useMemo(() => {
    if (!lang) return {};

    const chinese = /^zh(?:-|$)/i.test(lang);
    if (chinese) registerPunctuationFont();

    const stack = `var(--lobe-font-family-user, ${genFontFamily({ locale: lang })})`;
    const fontFamily = chinese ? `"${PUNCTUATION_FONT_FAMILY}", ${stack}` : stack;

    return {
      lang,
      style: { '--lobe-font-family': fontFamily, fontFamily } as CSSProperties,
    };
  }, [lang]);
};

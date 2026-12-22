import type { Translations } from '@betteroffice/pptx-i18n';
import type { TFunction } from 'i18next';

/** Text of the editor's own context menus and accessibility labels; English is built in. */
const loaders: Record<string, () => Promise<{ default: Translations }>> = {
  'ar': () => import('@betteroffice/pptx-i18n/ar'),
  'de-DE': () => import('@betteroffice/pptx-i18n/de'),
  'es-ES': () => import('@betteroffice/pptx-i18n/es'),
  'fr-FR': () => import('@betteroffice/pptx-i18n/fr'),
  'it-IT': () => import('@betteroffice/pptx-i18n/it'),
  'ja-JP': () => import('@betteroffice/pptx-i18n/ja'),
  'ko-KR': () => import('@betteroffice/pptx-i18n/ko'),
  'nl-NL': () => import('@betteroffice/pptx-i18n/nl'),
  'pl-PL': () => import('@betteroffice/pptx-i18n/pl'),
  'pt-BR': () => import('@betteroffice/pptx-i18n/pt-BR'),
  'ru-RU': () => import('@betteroffice/pptx-i18n/ru'),
  'tr-TR': () => import('@betteroffice/pptx-i18n/tr'),
  'vi-VN': () => import('@betteroffice/pptx-i18n/vi'),
  'zh-CN': () => import('@betteroffice/pptx-i18n/zh-CN'),
  'zh-TW': () => import('@betteroffice/pptx-i18n/zh-TW'),
};

/** Strings of the suggestion comparison the editor ships in English only. */
const comparison = (t: TFunction<'slides'>) => ({
  deletedShape: t('comparison.deletedShape'),
  deletedSlide: t('comparison.deletedSlide'),
  insertedShape: t('comparison.insertedShape'),
  insertedSlide: t('comparison.insertedSlide'),
  movedFrom: t('comparison.movedFrom', { number: '{number}' }),
  previewSlide: t('comparison.previewSlide', { number: '{number}' }),
  slideStrip: t('comparison.slideStrip'),
});

export const loadEditorLocale = async (
  language: string,
  t: TFunction<'slides'>,
): Promise<Translations> => {
  let locale: Translations = {};
  try {
    locale = (await loaders[language]?.())?.default ?? {};
  } catch (error) {
    // The editor still works in English.
    console.error('[slides] failed to load the editor locale:', error);
  }
  return { ...locale, proposals: { ...locale.proposals, ...comparison(t) } } as Translations;
};

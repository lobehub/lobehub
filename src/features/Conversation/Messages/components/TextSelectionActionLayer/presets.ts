import type { TFunction } from 'i18next';

export type SelectionPreset = 'explain' | 'search' | 'translate';

export const getSelectionPresets = (searchEnabled: boolean): SelectionPreset[] =>
  searchEnabled ? ['explain', 'translate', 'search'] : ['explain', 'translate'];

const getLanguageName = (language: string) => {
  try {
    return new Intl.DisplayNames([language], { type: 'language' }).of(language) ?? language;
  } catch {
    return language;
  }
};

export const getPresetPrompt = (
  preset: SelectionPreset,
  t: TFunction<'chat'>,
  language: string,
): string => {
  switch (preset) {
    case 'translate': {
      return t('textSelection.presetPrompt.translate', { language: getLanguageName(language) });
    }
    case 'search': {
      return t('textSelection.presetPrompt.search');
    }
    default: {
      return t('textSelection.presetPrompt.explain');
    }
  }
};

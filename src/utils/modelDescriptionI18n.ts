import { ModelProvider } from 'model-bank/modelProvider';

/**
 * i18n key for a model's description in the `models` namespace.
 *
 * LobeHub-hosted models use a dedicated prefix so their copy can be translated
 * independently from same-id self-hosted / third-party provider cards.
 */
export const getModelDescriptionI18nKey = (modelId: string, provider?: string): string =>
  provider === ModelProvider.LobeHub ? `lobehub.${modelId}.description` : `${modelId}.description`;

interface LocalizableModelDescription {
  description?: string;
  descriptionLocales?: Partial<Record<string, string>>;
}

/**
 * Picks a model description for `language`.
 *
 * Order: a `models` locale key in that exact language (normal launch flow, shipped with the
 * app) → the online config's `descriptionLocales[language]` (urgent launches that only change
 * config) → i18next's fallback chain, ending at the English `description`.
 *
 * The exact-language check matters: the English key exists for every synced online model, so
 * letting i18next fall back first would hide the config translation behind English copy.
 */
export const resolveModelDescription = ({
  hasLanguageKey,
  language,
  model,
  translate,
}: {
  /** Whether the `models` namespace has the description key in `language` itself. */
  hasLanguageKey: boolean;
  language?: string;
  model: LocalizableModelDescription;
  /** Looks up the locale key, with `model.description` as its default value. */
  translate: () => string;
}): string | undefined => {
  if (!model.description) return undefined;

  const configLocalized = language ? model.descriptionLocales?.[language]?.trim() : undefined;
  if (configLocalized && !hasLanguageKey) return configLocalized;

  return translate().trim() || undefined;
};

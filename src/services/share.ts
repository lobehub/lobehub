import { type PartialDeep } from 'type-fest';

import { LOBE_URL_IMPORT_NAME } from '@/const/url';
import { type UserSettings } from '@/types/user/settings';

/**
 * Settings sections a share link may carry. Only provider credentials and
 * provider model lists are meant to be shared this way (see the "Share settings
 * via URL" docs); every other section is dropped on import.
 */
export const SHARE_SETTINGS_IMPORTABLE_KEYS = ['keyVaults', 'languageModel'] as const;

type ShareSettingsImportableKey = (typeof SHARE_SETTINGS_IMPORTABLE_KEYS)[number];

export type ShareSettings = Pick<PartialDeep<UserSettings>, ShareSettingsImportableKey>;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * Keep only the sections a share link is allowed to change, and only provider
 * entries that are objects.
 */
export const pickShareSettings = (value: unknown): ShareSettings | undefined => {
  if (!isPlainObject(value)) return;

  const picked: Record<string, Record<string, unknown>> = {};

  for (const key of SHARE_SETTINGS_IMPORTABLE_KEYS) {
    const section = value[key];
    if (!isPlainObject(section)) continue;

    const providers = Object.fromEntries(
      Object.entries(section).filter(([, config]) => isPlainObject(config)),
    );
    if (Object.keys(providers).length > 0) picked[key] = providers;
  }

  return Object.keys(picked).length > 0 ? (picked as ShareSettings) : undefined;
};

/**
 * Providers a share link would change, in the order they first appear.
 */
export const getShareSettingsProviders = (settings: ShareSettings): string[] => [
  ...new Set(SHARE_SETTINGS_IMPORTABLE_KEYS.flatMap((key) => Object.keys(settings[key] ?? {}))),
];

class ShareService {
  /**
   * Creates a share settings URL with the provided settings.
   * @param settings - The settings object to be encoded in the URL.
   * @returns The share settings URL.
   */
  public createShareSettingsUrl = (settings: ShareSettings) => {
    return `/?${LOBE_URL_IMPORT_NAME}=${encodeURI(JSON.stringify(settings))}`;
  };

  /**
   * Decode share settings from search params. Sections other than
   * `SHARE_SETTINGS_IMPORTABLE_KEYS` are dropped.
   * @param settings
   * @returns
   */
  decodeShareSettings = (settings: string): { data?: ShareSettings; message?: string } => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(settings);
    } catch (e) {
      return { message: JSON.stringify(e) };
    }

    const data = pickShareSettings(parsed);
    if (!data) return { message: 'no importable settings' };

    return { data };
  };
}

export const shareService = new ShareService();

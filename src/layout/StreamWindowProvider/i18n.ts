import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';

import { DEFAULT_LANG } from '@/const/locale';
import defaultDevice from '@/locales/default/device';
import defaultElectron from '@/locales/default/electron';
import { normalizeLocale } from '@/locales/resources';

const NAMESPACES = ['device', 'electron'] as const;

type Resources = Record<string, string>;

const localeLoaders = import.meta.glob([
  '/locales/*/device.json',
  '/locales/*/electron.json',
]) as Record<string, () => Promise<{ default: Resources }>>;

const loadNamespace = async (lng: string, ns: string): Promise<Resources> => {
  const load = localeLoaders[`/locales/${lng}/${ns}.json`];
  if (!load) return {};
  try {
    return (await load()).default;
  } catch (error) {
    console.error(`Failed to load ${lng}/${ns}:`, error);
    return {};
  }
};

const loadLocale = async (lng: string) =>
  Object.fromEntries(
    await Promise.all(NAMESPACES.map(async (ns) => [ns, await loadNamespace(lng, ns)] as const)),
  );

export const createStreamI18n = async (lang?: string) => {
  const lng = normalizeLocale(lang);
  const instance = i18next.createInstance().use(initReactI18next);

  await instance.init({
    fallbackLng: DEFAULT_LANG,
    interpolation: { escapeValue: false },
    keySeparator: false,
    lng,
    ns: [...NAMESPACES],
    react: { useSuspense: false },
    resources: {
      [DEFAULT_LANG]: { device: defaultDevice, electron: defaultElectron },
      ...(lng === DEFAULT_LANG ? {} : { [lng]: await loadLocale(lng) }),
    },
    showSupportNotice: false,
  });

  return instance;
};

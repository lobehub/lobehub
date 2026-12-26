import { DEFAULT_LANG } from '@/const/locale';
import { applyBrandStrings } from '@/locales/brandPostProcessor';
import { type Locales } from '@/locales/resources';
import { normalizeLocale } from '@/locales/resources';

type ServerNamespace = 'auth' | 'metadata';
type NamespaceModule = { default: Record<string, string> };

// Only the SPA HTML shells translate on the server. A templated import through the `@` alias
// survives the server bundle unresolved and fails at runtime, so the files are globbed instead.
const defaultLoaders = import.meta.glob<NamespaceModule>([
  '../../../packages/locales/src/default/auth.ts',
  '../../../packages/locales/src/default/metadata.ts',
]);
const localeLoaders = import.meta.glob<NamespaceModule>([
  '../../../locales/*/auth.json',
  '../../../locales/*/metadata.json',
]);

const loadDefault = (ns: ServerNamespace) =>
  defaultLoaders[`../../../packages/locales/src/default/${ns}.ts`]();

const loadLocale = (ns: ServerNamespace, locale: string) => {
  if (locale === DEFAULT_LANG) return loadDefault(ns);

  const load = localeLoaders[`../../../locales/${locale}/${ns}.json`];
  if (load) return load();

  console.warn(`Translation file for ${locale}/${ns} not found, falling back to default`);
  return loadDefault(ns);
};

export const getLocale = async (hl?: string): Promise<Locales> => {
  if (hl) return normalizeLocale(hl) as Locales;
  return DEFAULT_LANG as Locales;
};

export const translation = async (ns: ServerNamespace, hl: string) => {
  let defaultI18ns: Record<string, string> = {};
  let i18ns: Record<string, string> = {};
  const lng = await getLocale(hl);

  try {
    const [defaultTranslations, localeTranslations] = await Promise.all([
      loadDefault(ns),
      loadLocale(ns, lng),
    ]);

    defaultI18ns = defaultTranslations.default;
    i18ns = localeTranslations.default;
  } catch (e) {
    console.error('Error while reading translation file', e);
  }

  return {
    locale: lng,
    t: (key: string, options: { [key: string]: string } = {}) => {
      if (!i18ns) return key;
      let content = i18ns[key] || defaultI18ns[key];
      if (!content) return key;
      if (options) {
        Object.entries(options).forEach(([k, value]) => {
          content = content.replace(`{{${k}}}`, value);
        });
      }
      // Mirror the client's brand post-processor (packages/locales/src/create.ts)
      // so SSR copy does not leak the upstream product's names either.
      return applyBrandStrings(content);
    },
  };
};

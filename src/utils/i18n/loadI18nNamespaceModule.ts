export interface LoadI18nNamespaceModuleParams {
  defaultLang: string;
  lng: string;
  normalizeLocale: (locale?: string) => string;
  ns: string;
}

const loadDefaultNamespace = async (ns: string) => {
  // A variable import of the directory also bundles sibling tests in Next.js.
  // The resource catalogue contains only registered translation namespaces.
  const { default: resources } = await import('@/locales/default');
  if (!Object.hasOwn(resources, ns)) throw new Error(`Missing default namespace: ${ns}`);

  return { default: resources[ns as keyof typeof resources] };
};

export const loadI18nNamespaceModule = async (params: LoadI18nNamespaceModuleParams) => {
  const { defaultLang, normalizeLocale, lng, ns } = params;

  if (lng === defaultLang) return loadDefaultNamespace(ns);

  try {
    return import(`@/../locales/${normalizeLocale(lng)}/${ns}.json`);
  } catch {
    return loadDefaultNamespace(ns);
  }
};

export interface LoadI18nNamespaceModuleWithFallbackParams extends LoadI18nNamespaceModuleParams {
  onFallback?: (params: { error: unknown; lng: string; ns: string }) => void;
}

export const loadI18nNamespaceModuleWithFallback = async (
  params: LoadI18nNamespaceModuleWithFallbackParams,
) => {
  const { onFallback, ...rest } = params;

  try {
    return await loadI18nNamespaceModule(rest);
  } catch (error) {
    onFallback?.({ error, lng: rest.lng, ns: rest.ns });
    return loadDefaultNamespace(rest.ns);
  }
};

import { describe, expect, it, vi } from 'vitest';

import {
  loadI18nNamespaceModule,
  loadI18nNamespaceModuleWithFallback,
} from './loadI18nNamespaceModule';

const defaultParams = {
  defaultLang: 'en-US',
  lng: 'en-US',
  normalizeLocale: (locale?: string) => locale ?? 'en-US',
  ns: 'common',
};

describe('loadI18nNamespaceModule', () => {
  it('loads an English namespace through the default resource catalogue', async () => {
    const resource = await loadI18nNamespaceModule(defaultParams);

    expect(resource.default).toMatchObject({ cancel: 'Cancel' });
  });

  it.each(['index', 'spendTriggerLabels.test'])(
    'does not expose the non-namespace module %s as a translation namespace',
    async (ns) => {
      await expect(loadI18nNamespaceModule({ ...defaultParams, ns })).rejects.toThrow();
    },
  );

  it('falls back to English when a translated namespace cannot load', async () => {
    const onFallback = vi.fn();
    const resource = await loadI18nNamespaceModuleWithFallback({
      ...defaultParams,
      lng: 'missing-locale',
      onFallback,
    });

    expect(resource.default).toMatchObject({ cancel: 'Cancel' });
    expect(onFallback).toHaveBeenCalledWith({
      error: expect.any(Error),
      lng: 'missing-locale',
      ns: 'common',
    });
  });
});

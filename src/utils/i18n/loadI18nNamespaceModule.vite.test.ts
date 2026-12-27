import { describe, expect, it, vi } from 'vitest';

import { loadI18nNamespaceModule } from './loadI18nNamespaceModule.vite';

vi.mock('/packages/locales/src/default/spend.test.ts', () => ({
  default: { source: 'test module' },
}));

describe('loadI18nNamespaceModule.vite', () => {
  it('rejects test files as translation namespaces', async () => {
    await expect(
      loadI18nNamespaceModule({
        defaultLang: 'en-US',
        lng: 'en-US',
        normalizeLocale: (locale) => locale ?? 'en-US',
        ns: 'spend.test',
      }),
    ).rejects.toThrow('Missing default namespace: spend.test');
  });
});

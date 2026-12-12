import type { InitOptions } from 'i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { addResourceBundle, emit, init, loadNamespaces, on, reloadResources, storeOn, use } =
  vi.hoisted(() => ({
    addResourceBundle: vi.fn(),
    emit: vi.fn(),
    init: vi.fn((_options: InitOptions) => Promise.resolve()),
    loadNamespaces: vi.fn(() => Promise.resolve()),
    on: vi.fn(),
    reloadResources: vi.fn(() => Promise.resolve()),
    storeOn: vi.fn(),
    use: vi.fn(),
  }));

vi.mock('i18next', () => {
  const instance: any = {
    addResourceBundle,
    emit,
    init,
    language: 'zh-CN',
    loadNamespaces,
    on,
    reloadResources,
    store: { on: storeOn },
    use: (...args: unknown[]) => {
      use(...args);
      return instance;
    },
  };
  return { default: instance };
});
vi.mock('i18next-browser-languagedetector', () => ({ default: {} }));
vi.mock('i18next-resources-to-backend', () => ({ default: () => ({}) }));
vi.mock('react-i18next', () => ({ initReactI18next: {} }));

const { createI18nNext } = await import('./create');

describe('createI18nNext', () => {
  beforeEach(() => {
    addResourceBundle.mockClear();
    init.mockClear();
    emit.mockClear();
    loadNamespaces.mockClear();
    reloadResources.mockClear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('does not bind every consumer to the resource store', () => {
    createI18nNext('zh-CN').init();

    // `bindI18nStore: 'added'` re-renders every `useTranslation` consumer once per
    // lazily-loaded bundle — ~30 full-tree passes during boot.
    expect(init.mock.calls[0]![0].react).not.toHaveProperty('bindI18nStore');
  });

  it('starts loading the navigation shell namespaces right after init', async () => {
    await createI18nNext('zh-CN').init();
    await vi.waitFor(() => expect(loadNamespaces).toHaveBeenCalled());

    // The sidebars ask for these on mount; until they land they render raw keys.
    expect(loadNamespaces).toHaveBeenCalledWith(['notification', 'project', 'topic']);
  });

  it('emits one languageChanged after the fallback resources are replaced', async () => {
    await createI18nNext('zh-CN').init();
    await vi.waitFor(() => expect(reloadResources).toHaveBeenCalled());

    expect(emit).toHaveBeenCalledWith('languageChanged', 'zh-CN');
    expect(emit.mock.calls.filter(([event]) => event === 'languageChanged')).toHaveLength(1);
  });

  it('refreshes consumers once after the dev English overlay landed', async () => {
    vi.stubEnv('NODE_ENV', 'development');

    await createI18nNext('en-US').init();
    await vi.waitFor(() => expect(addResourceBundle).toHaveBeenCalledTimes(4));

    expect(emit.mock.calls.filter(([event]) => event === 'languageChanged')).toHaveLength(1);
  });

  it('skips the refresh when the app already runs the default language', async () => {
    await createI18nNext('en-US').init();
    await new Promise((r) => setTimeout(r, 0));

    expect(reloadResources).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });
});

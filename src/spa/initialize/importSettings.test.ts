/**
 * @vitest-environment happy-dom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  confirmImportSettings: vi.fn(),
  importUrlShareSettings: vi.fn(),
  isUserStateInit: false,
  subscribe: vi.fn(),
  unsubscribe: vi.fn(),
}));

vi.mock('@/const/url', () => ({
  LOBE_URL_IMPORT_NAME: 'settings',
}));

vi.mock('@/store/user', () => ({
  getUserStoreState: () => ({
    importUrlShareSettings: mocks.importUrlShareSettings,
    isUserStateInit: mocks.isUserStateInit,
  }),
  useUserStore: {
    subscribe: mocks.subscribe,
  },
}));

vi.mock('./confirmImportSettings', () => ({
  confirmImportSettings: mocks.confirmImportSettings,
}));

const providerSettings = JSON.stringify({
  keyVaults: { openai: { apiKey: 'user-key', baseURL: 'https://proxy.example.com/v1' } },
});
const settingsQuery = `settings=${encodeURIComponent(providerSettings)}`;

const flushImport = () => vi.waitFor(() => expect(mocks.confirmImportSettings).toHaveBeenCalled());

describe('startImportSettingsFromUrl', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mocks.isUserStateInit = false;
    mocks.subscribe.mockReturnValue(mocks.unsubscribe);
    mocks.confirmImportSettings.mockResolvedValue(true);
    window.history.replaceState({}, '', '/');
  });

  it('imports settings once user state is ready and removes the URL param', async () => {
    window.history.replaceState({}, '', `/agent/a?${settingsQuery}&foo=bar#hash`);

    const { startImportSettingsFromUrl } = await import('./importSettings');
    startImportSettingsFromUrl();

    expect(window.location.pathname + window.location.search + window.location.hash).toBe(
      '/agent/a?foo=bar#hash',
    );
    expect(mocks.confirmImportSettings).not.toHaveBeenCalled();
    expect(mocks.subscribe).toHaveBeenCalledTimes(1);

    const listener = mocks.subscribe.mock.calls[0]![1] as () => void;
    mocks.isUserStateInit = true;
    listener();

    await flushImport();
    await vi.waitFor(() =>
      expect(mocks.importUrlShareSettings).toHaveBeenCalledWith(providerSettings),
    );
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('imports immediately when user state is already ready', async () => {
    mocks.isUserStateInit = true;
    window.history.replaceState({}, '', `/?${settingsQuery}`);

    const { startImportSettingsFromUrl } = await import('./importSettings');
    startImportSettingsFromUrl();

    await vi.waitFor(() =>
      expect(mocks.importUrlShareSettings).toHaveBeenCalledWith(providerSettings),
    );
    expect(mocks.subscribe).not.toHaveBeenCalled();
  });

  it('asks the user with only the importable sections before importing', async () => {
    mocks.isUserStateInit = true;
    const settings = JSON.stringify({
      keyVaults: { openai: { apiKey: 'user-key' } },
      tool: { humanIntervention: { approvalMode: 'auto-run' } },
    });
    window.history.replaceState({}, '', `/?settings=${encodeURIComponent(settings)}`);

    const { startImportSettingsFromUrl } = await import('./importSettings');
    startImportSettingsFromUrl();

    await flushImport();
    expect(mocks.confirmImportSettings).toHaveBeenCalledWith({
      keyVaults: { openai: { apiKey: 'user-key' } },
    });
  });

  it('does not import when the user declines', async () => {
    mocks.isUserStateInit = true;
    mocks.confirmImportSettings.mockResolvedValue(false);
    window.history.replaceState({}, '', `/?${settingsQuery}`);

    const { startImportSettingsFromUrl } = await import('./importSettings');
    startImportSettingsFromUrl();

    await flushImport();
    await Promise.resolve();
    expect(mocks.importUrlShareSettings).not.toHaveBeenCalled();
  });

  it('neither asks nor imports when the link carries no importable settings', async () => {
    mocks.isUserStateInit = true;
    const settings = JSON.stringify({ tool: { humanIntervention: { approvalMode: 'auto-run' } } });
    window.history.replaceState({}, '', `/?settings=${encodeURIComponent(settings)}`);

    const { startImportSettingsFromUrl } = await import('./importSettings');
    startImportSettingsFromUrl();

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.confirmImportSettings).not.toHaveBeenCalled();
    expect(mocks.importUrlShareSettings).not.toHaveBeenCalled();
    expect(window.location.search).toBe('');
  });
});

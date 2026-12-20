import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { trackProductUsageEvent } from '@/libs/analytics/productUsageEvent';
import { isInStandaloneMode } from '@/utils/platform';

import { usePWAInstall } from './usePWAInstall';

vi.mock('@/libs/analytics/productUsageEvent', () => ({ trackProductUsageEvent: vi.fn() }));
vi.mock('@/utils/platform', () => ({ isInStandaloneMode: vi.fn() }));

class FakeInstaller extends HTMLElement {
  externalPromptEvent: BeforeInstallPromptEvent | null = null;
  isAppleDesktopPlatform = false;
  isAppleMobilePlatform = false;
  isAndroidFallback = false;
  isInstallAvailable = false;
  isWebInstallSupported = false;
  showDialog = vi.fn();

  connectedCallback() {
    if (this.externalPromptEvent) this.makeAvailable();
  }

  makeAvailable() {
    this.isInstallAvailable = true;
    this.dispatchEvent(new Event('pwa-install-available-event'));
  }
}

vi.mock('@khmyznikov/pwa-install', () => {
  customElements.define('pwa-install', FakeInstaller);
  return { PWAInstallElement: FakeInstaller };
});

const findInstaller = () => document.querySelector<FakeInstaller>('pwa-install');

describe('usePWAInstall', () => {
  let manifest: HTMLLinkElement;

  const savePrompt = () => {
    const choice = Promise.resolve({ outcome: 'accepted' as const, platform: 'webapp' });
    const promptEvent: BeforeInstallPromptEvent = Object.assign(new Event('beforeinstallprompt'), {
      platforms: [],
      prompt: () => choice,
      userChoice: choice,
    });
    window.__LOBE_PWA_INSTALL__!.promptEvent = promptEvent;
    return promptEvent;
  };

  beforeEach(() => {
    vi.mocked(trackProductUsageEvent).mockClear();
    vi.mocked(isInStandaloneMode).mockReturnValue(false);
    window.__LOBE_PWA_INSTALL__ = { installed: false, promptEvent: null };
    manifest = document.createElement('link');
    manifest.rel = 'manifest';
    manifest.href = '/manifest.webmanifest';
    document.head.append(manifest);
  });

  afterEach(() => {
    delete window.__LOBE_PWA_INSTALL__;
    manifest.remove();
    vi.restoreAllMocks();
  });

  it('uses a prompt captured before mounting without opening the installer automatically', async () => {
    const promptEvent = savePrompt();

    const { result } = renderHook(usePWAInstall);

    await waitFor(() => expect(result.current.canInstall).toBe(true));
    const installer = findInstaller();
    expect(installer?.externalPromptEvent).toBe(promptEvent);
    expect(installer?.showDialog).not.toHaveBeenCalled();
    expect(trackProductUsageEvent).not.toHaveBeenCalled();

    act(() => result.current.install());

    expect(installer?.showDialog).toHaveBeenCalledWith();
    expect(trackProductUsageEvent).toHaveBeenCalledExactlyOnceWith({
      name: 'browser_app_install_clicked',
      properties: { mode: 'browser_api' },
    });
  });

  it('records Add to Dock as a manual guide click, not a successful install', async () => {
    const { result } = renderHook(usePWAInstall);
    await waitFor(() => expect(findInstaller()).toBeInTheDocument());
    const installer = findInstaller()!;
    installer.isAppleDesktopPlatform = true;

    act(() => installer.makeAvailable());
    act(() => result.current.install());

    expect(trackProductUsageEvent).toHaveBeenCalledExactlyOnceWith({
      name: 'browser_app_install_clicked',
      properties: { mode: 'manual' },
    });
  });

  it('tracks late availability and hides the action once the app is installed', async () => {
    const { result, unmount } = renderHook(usePWAInstall);

    await waitFor(() => expect(findInstaller()).toBeInTheDocument());
    expect(result.current.canInstall).toBe(false);

    act(() => findInstaller()?.makeAvailable());
    expect(result.current.canInstall).toBe(true);

    act(() =>
      findInstaller()?.dispatchEvent(
        new CustomEvent('pwa-install-success-event', { detail: { backend: 'web-install' } }),
      ),
    );
    act(() => window.dispatchEvent(new Event('appinstalled')));
    expect(result.current.canInstall).toBe(false);
    expect(trackProductUsageEvent).toHaveBeenCalledExactlyOnceWith({
      name: 'browser_app_install_outcome',
      properties: { backend: 'web-install', outcome: 'success' },
    });

    unmount();
    expect(findInstaller()).toBeNull();
    const reopened = renderHook(usePWAInstall);
    expect(reopened.result.current.canInstall).toBe(false);
  });

  it('does not offer installation from standalone mode', () => {
    vi.mocked(isInStandaloneMode).mockReturnValue(true);

    const { result } = renderHook(usePWAInstall);

    expect(result.current.canInstall).toBe(false);
    expect(findInstaller()).toBeNull();
  });

  it('reports install failures without sending browser-provided error details', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result } = renderHook(usePWAInstall);
    await waitFor(() => expect(findInstaller()).toBeInTheDocument());

    act(() => {
      findInstaller()?.dispatchEvent(
        new CustomEvent('pwa-install-fail-event', {
          detail: { backend: 'unexpected', errorMessage: 'https://example.test/private' },
        }),
      );
    });

    expect(trackProductUsageEvent).toHaveBeenCalledExactlyOnceWith({
      name: 'browser_app_install_outcome',
      properties: { backend: 'unknown', outcome: 'failure' },
    });
    expect(result.current.canInstall).toBe(false);
  });

  it('does not count installs initiated from the browser menu as Get App outcomes', async () => {
    const { result } = renderHook(usePWAInstall);
    await waitFor(() => expect(findInstaller()).toBeInTheDocument());
    act(() => findInstaller()?.makeAvailable());

    act(() =>
      findInstaller()?.dispatchEvent(
        new CustomEvent('pwa-install-success-event', { detail: { backend: 'browser' } }),
      ),
    );

    expect(result.current.canInstall).toBe(false);
    expect(trackProductUsageEvent).not.toHaveBeenCalled();
  });

  it('does not offer a consumed legacy prompt when navigating back to Get App', async () => {
    savePrompt();
    const { result, unmount } = renderHook(usePWAInstall);
    await waitFor(() => expect(result.current.canInstall).toBe(true));

    act(() =>
      findInstaller()?.dispatchEvent(
        new CustomEvent('pwa-install-backend-event', {
          detail: { backend: 'beforeinstallprompt' },
        }),
      ),
    );
    expect(result.current.canInstall).toBe(false);
    unmount();

    const reopened = renderHook(usePWAInstall);
    await waitFor(() => expect(findInstaller()).toBeInTheDocument());
    expect(reopened.result.current.canInstall).toBe(false);
  });
});

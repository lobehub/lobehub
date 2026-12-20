import type { PWAInstallElement } from '@khmyznikov/pwa-install';
import { useEffect, useRef, useState } from 'react';

import { isDesktop } from '@/const/version';
import { trackProductUsageEvent } from '@/libs/analytics/productUsageEvent';
import { isInStandaloneMode } from '@/utils/platform';

const getInstallBackend = (event: Event) => {
  const backend: unknown = event instanceof CustomEvent ? event.detail?.backend : undefined;
  switch (backend) {
    case 'beforeinstallprompt':
    case 'web-install':
    case 'manual':
    case 'browser': {
      return backend;
    }
    default: {
      return 'unknown';
    }
  }
};

export const usePWAInstall = () => {
  const [canInstall, setCanInstall] = useState(false);
  const installer = useRef<PWAInstallElement | null>(null);

  useEffect(() => {
    const state = window.__LOBE_PWA_INSTALL__;
    if (
      isDesktop ||
      !state ||
      state.installed ||
      isInStandaloneMode() ||
      window.matchMedia('(display-mode: tabbed)').matches
    )
      return;

    const manifest = document.querySelector<HTMLLinkElement>('link[rel~="manifest"][href]');
    if (!manifest) return;

    let active = true;
    let dispose: (() => void) | undefined;

    void import('@khmyznikov/pwa-install')
      .then(({ PWAInstallElement }) => {
        if (!active || state.installed) return;

        const element = new PWAInstallElement();
        element.manifestUrl = manifest.href;
        element.manualApple = true;
        element.manualChrome = true;
        element.externalPromptEvent = state.promptEvent;

        const updateAvailability = () => {
          setCanInstall(!state.installed && element.isInstallAvailable);
        };
        const onInstalled = () => {
          state.installed = true;
          state.promptEvent = null;
          setCanInstall(false);
        };
        const onSuccess = (event: Event) => {
          onInstalled();

          const backend = getInstallBackend(event);
          // The library reports installs from the browser's own menu as well.
          if (backend === 'browser') return;
          void trackProductUsageEvent({
            name: 'browser_app_install_outcome',
            properties: { backend, outcome: 'success' },
          });
        };
        const onBackend = (event: Event) => {
          if (getInstallBackend(event) !== 'beforeinstallprompt') return;

          // A native prompt can only be used once, including when the user dismisses it.
          state.promptEvent = null;
          if (!element.isWebInstallSupported) setCanInstall(false);
        };
        const onFailure = (event: Event) => {
          void trackProductUsageEvent({
            name: 'browser_app_install_outcome',
            properties: { backend: getInstallBackend(event), outcome: 'failure' },
          });
          console.error(
            'PWA installation failed',
            event instanceof CustomEvent ? event.detail : event,
          );
        };

        const listeners = new AbortController();
        const options = { signal: listeners.signal };
        element.addEventListener('pwa-install-available-event', updateAvailability, options);
        element.addEventListener('pwa-install-success-event', onSuccess, options);
        element.addEventListener('pwa-install-backend-event', onBackend, options);
        element.addEventListener('pwa-install-fail-event', onFailure, options);
        window.addEventListener('appinstalled', onInstalled, options);

        dispose = () => {
          listeners.abort();
          element.remove();
          installer.current = null;
        };
        installer.current = element;
        document.body.append(element);
        updateAvailability();
      })
      .catch((error: unknown) => {
        console.error('Failed to load the PWA installer', error);
      });

    return () => {
      active = false;
      dispose?.();
    };
  }, []);

  return {
    canInstall,
    install: () => {
      const element = installer.current;
      if (!canInstall || !element) return;

      element.showDialog();
      const manual =
        element.isAppleDesktopPlatform ||
        element.isAppleMobilePlatform ||
        element.isAndroidFallback;
      void trackProductUsageEvent({
        name: 'browser_app_install_clicked',
        properties: { mode: manual ? 'manual' : 'browser_api' },
      });
    },
  };
};

import type { PWAInstallElement } from '@khmyznikov/pwa-install';
import { useEffect, useRef, useState } from 'react';

import { isDesktop } from '@/const/version';
import { isInStandaloneMode } from '@/utils/platform';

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
        const onBackend = (event: Event) => {
          if (!(event instanceof CustomEvent) || event.detail?.backend !== 'beforeinstallprompt')
            return;

          // A native prompt can only be used once, including when the user dismisses it.
          state.promptEvent = null;
          if (!element.isWebInstallSupported) setCanInstall(false);
        };
        const onFailure = (event: Event) => {
          console.error(
            'PWA installation failed',
            event instanceof CustomEvent ? event.detail : event,
          );
        };

        const listeners = new AbortController();
        const options = { signal: listeners.signal };
        element.addEventListener('pwa-install-available-event', updateAvailability, options);
        element.addEventListener('pwa-install-success-event', onInstalled, options);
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
      if (canInstall) installer.current?.showDialog();
    },
  };
};

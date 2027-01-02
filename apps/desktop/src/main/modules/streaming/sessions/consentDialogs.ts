import { app, BrowserWindow, dialog } from 'electron';

import {
  askDesktopConsent,
  CONSENT_TIMEOUT_MS,
  type ConsentChoice,
  type ConsentPrompt,
} from '../consent/desktopConsent';
import { consentContent, type ConsentWindowContent, type Translate } from './consentContent';
import { showConsentWindow } from './consentWindow';

/**
 * A small always-on-top window of its own for a dialog to be a sheet on, so it shows over whatever
 * is in front. Not app-modal: an app-modal message box ignores its abort signal on macOS
 * (measured), so a timeout could never close it.
 */
const dialogHost = (title: string, options: { allSpaces?: boolean; focus?: boolean } = {}) => {
  const host = new BrowserWindow({
    alwaysOnTop: true,
    fullscreenable: false,
    height: 200,
    maximizable: false,
    minimizable: false,
    resizable: false,
    title,
    width: 480,
  });
  if (options.allSpaces) host.setVisibleOnAllWorkspaces(true);
  if (options.focus && process.platform === 'darwin') app.focus({ steal: true });
  return host;
};

/**
 * Windows, remote control not on yet: may a viewer that just tried to connect turn it on? On top of
 * everything like the consent dialog; Not Now is the default, and closing it or no answer refuses.
 */
export const showRemoteControlPrompt = async (
  t: Translate,
  viewerName: string | undefined,
  signal: AbortSignal,
) => {
  const host = dialogHost(t('remoteControlPrompt.title'));
  try {
    const { response } = await dialog.showMessageBox(host, {
      buttons: [t('remoteControlPrompt.deny'), t('remoteControlPrompt.allow')],
      cancelId: 0,
      defaultId: 0,
      detail: t('remoteControlPrompt.detail'),
      message: t('remoteControlPrompt.message', {
        viewer: viewerName ?? t('remoteControlPrompt.someone'),
      }),
      noLink: true,
      signal,
      title: t('remoteControlPrompt.title'),
      type: 'question',
    });
    return response === 1 && !signal.aborted;
  } finally {
    host.destroy();
  }
};

/** Shows the consent panel natively; undefined when it cannot, and the app's window shows instead. */
export type ShowNativeConsent = (
  content: ConsentWindowContent,
  signal: AbortSignal,
) => Promise<ConsentChoice | undefined> | undefined;

/**
 * Asks the person here whether a viewer may stream the desktop, or only the Simulators
 * (`prompt.scope`), in LobeHub's consent window: one window with the digits to compare when both
 * ends signed. On a Mac the streaming helper draws it natively (`native`); elsewhere, or without
 * the helper, it is the app's own window. Closing it, Escape, 30 seconds without an answer and
 * `ended` all refuse.
 */
export const askConsentWindow = (
  t: Translate,
  prompt: ConsentPrompt,
  ended?: AbortSignal,
  native?: ShowNativeConsent,
) => {
  const content = consentContent(t, prompt, {
    expiresAt: Date.now() + CONSENT_TIMEOUT_MS,
    platform: process.platform === 'win32' ? 'win' : 'mac',
  });
  return askDesktopConsent(
    (signal) => native?.(content, signal) ?? showConsentWindow(content, signal),
    CONSENT_TIMEOUT_MS,
    ended,
  );
};

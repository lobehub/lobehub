import { app, BrowserWindow, dialog } from 'electron';

import {
  askDesktopConsent,
  CONSENT_BUTTONS,
  CONSENT_TIMEOUT_MS,
  type ConsentChoice,
  type ConsentPrompt,
} from '../consent/desktopConsent';

type Translate = (key: string, options?: Record<string, unknown>) => string;

/**
 * A small always-on-top window of its own for a dialog to be a sheet on, so it shows over whatever
 * is in front. Not app-modal: an app-modal message box ignores its abort signal on macOS
 * (measured), so the 30-second timeout could never close it.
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

/** The buttons of a consent dialog: "always allow" only for a viewer that can be remembered. */
const consentChoices = (offerAlways: boolean) =>
  offerAlways ? CONSENT_BUTTONS : CONSENT_BUTTONS.filter((choice) => choice !== 'always');

/** What the desktop consent dialog says, by why it asks. */
const consentText = (t: Translate, prompt: ConsentPrompt) => {
  const pc = process.platform === 'win32';
  const viewer = prompt.viewerName;
  // A Windows PC is asked by its service-side app: no hidden display for single windows there.
  const access = t(pc ? 'streamingConsent.detailPc' : 'streamingConsent.detail');
  const asks = t(pc ? 'streamingConsent.messagePc' : 'streamingConsent.message', { viewer });
  switch (prompt.kind) {
    case 'changed': {
      // No digits: it stopped signing, or this Mac could not sign. Nothing to compare.
      const changed = prompt.code
        ? t('streamingConsent.changedDetail', { code: prompt.code })
        : t('streamingConsent.changedUnverifiedDetail');
      return {
        detail: [changed, access].join('\n\n'),
        message: t('streamingConsent.changedMessage', { viewer }),
      };
    }
    case 'confirm': {
      return {
        detail: [t('streamingConsent.confirmDetail', { code: prompt.code }), access].join('\n\n'),
        message: asks,
      };
    }
    default: {
      return {
        detail: prompt.unverified
          ? [t('streamingConsent.unverifiedDetail'), access].join('\n\n')
          : access,
        message: asks,
      };
    }
  }
};

/** Shows a consent dialog with `choices` as its buttons; Deny is the default and the cancel. */
const showChoices = async (
  t: Translate,
  choices: readonly ConsentChoice[],
  text: { detail: string; message: string; title: string },
  signal: AbortSignal,
) => {
  const host = dialogHost(text.title, { allSpaces: true, focus: true });
  const deny = choices.indexOf('deny');
  try {
    const { response } = await dialog.showMessageBox(host, {
      buttons: choices.map((choice) => t(`streamingConsent.${choice}`)),
      cancelId: deny,
      defaultId: deny,
      detail: text.detail,
      message: text.message,
      noLink: true,
      signal,
      title: text.title,
      type: 'warning',
    });
    return response;
  } finally {
    host.destroy();
  }
};

/** Asks the person here whether a viewer may stream the desktop, until `ended` closes it. */
export const askDesktopConsentDialog = (
  t: Translate,
  prompt: ConsentPrompt,
  ended?: AbortSignal,
) => {
  const choices = consentChoices(prompt.offerAlways);
  const title = t(
    prompt.kind === 'changed' ? 'streamingConsent.changedTitle' : 'streamingConsent.title',
  );
  return askDesktopConsent(
    (signal) => showChoices(t, choices, { ...consentText(t, prompt), title }, signal),
    choices,
    CONSENT_TIMEOUT_MS,
    ended,
  );
};

/** Asks the person here whether a viewer may stream this Mac's Simulators. */
export const askSimulatorConsentDialog = (
  t: Translate,
  prompt: { offerAlways: boolean; viewerName: string },
  ended?: AbortSignal,
) => {
  const choices = consentChoices(prompt.offerAlways);
  const text = {
    detail: t('streamingConsent.simulatorDetail'),
    message: t('streamingConsent.simulatorMessage', { viewer: prompt.viewerName }),
    title: t('streamingConsent.title'),
  };
  return askDesktopConsent(
    (signal) => showChoices(t, choices, text, signal),
    choices,
    CONSENT_TIMEOUT_MS,
    ended,
  );
};

/**
 * After "always allow": do the six digits here match the viewer's screen? Only then is the viewer
 * allowed from now on. Not matching is the default, and closing it or no answer refuses.
 */
export const confirmPairingCode = async (
  t: Translate,
  viewerName: string,
  code: string,
  ended?: AbortSignal,
) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONSENT_TIMEOUT_MS);
  const close = () => controller.abort();
  ended?.addEventListener('abort', close);
  if (ended?.aborted) close();
  const host = dialogHost(t('streamingConsent.title'), { allSpaces: true });
  try {
    const { response } = await dialog.showMessageBox(host, {
      buttons: [t('streamingConsent.codeMismatch'), t('streamingConsent.codeMatch')],
      cancelId: 0,
      defaultId: 0,
      detail: t('streamingConsent.codeDetail', { viewer: viewerName }),
      message: t('streamingConsent.codeMessage', { code }),
      noLink: true,
      signal: controller.signal,
      title: t('streamingConsent.title'),
      type: 'question',
    });
    return response === 1 && !controller.signal.aborted;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    ended?.removeEventListener('abort', close);
    host.destroy();
  }
};

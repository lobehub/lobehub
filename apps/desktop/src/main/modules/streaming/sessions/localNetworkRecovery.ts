import { dialog, Notification, shell } from 'electron';

type Translate = (key: string, options?: Record<string, unknown>) => string;

// System Settings has no anchor for the Local Network pane (none in the Privacy extension's
// Privacy_* list as of macOS 27.2), so this opens Privacy & Security one click above it.
export const LOCAL_NETWORK_SETTINGS_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy';

export const openLocalNetworkSettings = () => shell.openExternal(LOCAL_NETWORK_SETTINGS_URL);

const CHOICES = ['restart', 'openSettings', 'later'] as const;

/**
 * Tells whoever sits at this Mac that a viewer could not reach it. A notification rather than a
 * dialog: an unattended Mac would otherwise pile up one modal per attempt.
 */
export const createLocalNetworkNotice = (options: { relaunch: () => void; t: Translate }) => {
  const { relaunch, t } = options;
  let current: Notification | undefined;

  const askHowToFix = async () => {
    const { response } = await dialog.showMessageBox({
      buttons: CHOICES.map((choice) => t(`streamingLocalNetwork.${choice}`)),
      cancelId: CHOICES.indexOf('later'),
      defaultId: CHOICES.indexOf('restart'),
      detail: t('streamingLocalNetwork.detail'),
      message: t('streamingLocalNetwork.message'),
      noLink: true,
      type: 'warning',
    });
    if (CHOICES[response] === 'restart') relaunch();
    else if (CHOICES[response] === 'openSettings') void openLocalNetworkSettings();
  };

  return () => {
    if (!Notification.isSupported()) return;
    current?.close();
    current = new Notification({
      body: t('streamingLocalNetwork.body'),
      title: t('streamingLocalNetwork.title'),
    });
    current.on('click', () => void askHowToFix());
    current.show();
  };
};

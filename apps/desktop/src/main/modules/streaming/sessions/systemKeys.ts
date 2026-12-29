import {
  isSupported,
  keyCapturePermissions,
  openKeyCapture,
  requestKeyCapturePermissions,
} from '@lobechat/electron-mac-stream';

import type { SystemKeys } from './viewerKeyboard';

/**
 * Takes the keys macOS keeps for itself (⌘Tab, ⌘Space) for a streaming viewer window, as Screen
 * Sharing does. The first refusal of a run asks macOS for the permissions, which lists the app in
 * System Settings; the window then tells the person how to allow them.
 */
export const createSystemKeys = (log: { warn: (message: string, error: unknown) => void }) => {
  let asked = false;
  return (): SystemKeys | null => {
    try {
      const capture = openKeyCapture();
      return { release: () => capture.close() };
    } catch (error) {
      log.warn('System shortcuts stay with this Mac', error);
      if (!asked) {
        asked = true;
        requestKeyCapturePermissions();
      }
      return null;
    }
  };
};

export const systemKeysSupported = () => process.platform === 'darwin' && isSupported();

/**
 * Which permission the person still has to allow, Input Monitoring first; undefined when both read
 * as allowed, where only a restart makes them count (a grant made while the app runs).
 */
export const missingSystemKeysPermission = () => {
  const { accessibility, inputMonitoring } = keyCapturePermissions();
  if (!inputMonitoring) return 'inputMonitoring';
  if (!accessibility) return 'accessibility';
  return undefined;
};

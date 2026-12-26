const KEY_PREFIX = 'lobehub:streaming:clipboard-sync:';

export interface ClipboardSyncPreference {
  read: () => boolean;
  write: (enabled: boolean) => void;
}

/**
 * Whether the clipboard is synced with `deviceId`. Off until switched on, and kept per device: a
 * streamed Mac can be one a whole workspace shares.
 */
export const clipboardSyncPreference = (deviceId: string): ClipboardSyncPreference => {
  const key = `${KEY_PREFIX}${deviceId}`;
  return {
    read: () => {
      try {
        return localStorage.getItem(key) === '1';
      } catch {
        return false;
      }
    },
    write: (enabled) => {
      try {
        if (enabled) localStorage.setItem(key, '1');
        else localStorage.removeItem(key);
      } catch {
        // Without storage the choice lasts as long as the window.
      }
    },
  };
};

import * as winStream from '@lobechat/electron-win-stream';

/** Turns on publishing a Windows desktop while it is being tried out: `LOBEHUB_WIN_STREAM=1`. */
export const WIN_STREAM_FLAG = 'LOBEHUB_WIN_STREAM';

interface WindowsAddon {
  /**
   * Whether the native binding exports `name`; the display stream is its `VideoStream` class.
   * Missing from the shell that only raised the timer: the package ships with the shell.
   */
  has?: (name: string) => boolean;
  isSupported: () => boolean;
}

/**
 * Whether this desktop publishes its display to the account's other desktops. A Mac does. Windows
 * does when switched on and its shell has an addon that streams the display (a newer core can run
 * on an older shell). Other platforms only view.
 */
export const publishesDesktop = (
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
  addon: WindowsAddon = winStream,
): boolean => {
  if (platform === 'darwin') return true;
  if (platform !== 'win32') return false;
  return (
    env[WIN_STREAM_FLAG] === '1' &&
    addon.isSupported() &&
    typeof addon.has === 'function' &&
    addon.has('VideoStream')
  );
};

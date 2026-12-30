import * as winStream from '@lobechat/electron-win-stream';

interface TimerAddon {
  isSupported: () => boolean;
  /** Missing from a shell whose addon predates it. */
  raiseTimerResolution?: () => boolean;
}

/**
 * Raises the stream host's timer to 1 ms on Windows. libdatachannel's video pacer runs every 2 ms
 * and may send at most one interval of budget per run; on Windows' default 15.6 ms tick it sends
 * about an eighth of its rate, and a moving picture falls seconds behind. Returns whether it did.
 */
export const raiseHostTimerResolution = (
  platform: NodeJS.Platform = process.platform,
  addon: TimerAddon = winStream,
): boolean => {
  if (platform !== 'win32' || !addon.isSupported() || !addon.raiseTimerResolution) return false;
  return addon.raiseTimerResolution();
};

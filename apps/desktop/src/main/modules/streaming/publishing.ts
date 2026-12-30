import {
  type RemoteControlCondition,
  remoteControlCondition,
} from './native/remoteControlCondition';

/**
 * Whether this desktop publishes its display to the account's other desktops. A Mac does. Windows
 * does while its remote control service runs for this account and can stream now
 * (apps/remote-control-win, turned on in Settings › Devices): the service's publisher streams it
 * over a gateway connection of its own. Other platforms only view.
 */
export const publishesDesktop = (
  platform: NodeJS.Platform = process.platform,
  condition: RemoteControlCondition = remoteControlCondition(),
): boolean => {
  if (platform === 'darwin') return true;
  return platform === 'win32' && condition === 'on';
};

/**
 * Whether this app's own (Electron) stream host publishes: on a Mac only. On Windows the service's
 * publisher answers stream opens, so the app's connection never offers the desktop itself.
 */
export const electronPublishesDesktop = (platform: NodeJS.Platform = process.platform) =>
  platform === 'darwin';

/**
 * What a Windows PC tells viewers about remote control when it cannot be streamed: `off` (they
 * explain how to turn it on) or `otherUser` (another Windows user is at it). Nothing when it
 * streams, on other platforms, or while this LobeHub waits for the service's publisher to match it.
 */
export const remoteControlMetadata = (
  platform: NodeJS.Platform = process.platform,
  condition: RemoteControlCondition = remoteControlCondition(),
): 'off' | 'otherUser' | undefined => {
  if (platform !== 'win32') return undefined;
  if (condition === 'off') return 'off';
  if (condition === 'otherUser') return 'otherUser';
  return undefined;
};

import {
  type RemoteControlServiceState,
  remoteControlServiceState,
} from './native/remoteControlService';

/**
 * Whether this desktop publishes its display to the account's other desktops. A Mac does. Windows
 * does while its remote control service runs (apps/remote-control-win, turned on in Settings ›
 * Devices): the service's publisher streams it over a gateway connection of its own. Other
 * platforms only view.
 */
export const publishesDesktop = (
  platform: NodeJS.Platform = process.platform,
  service: RemoteControlServiceState = remoteControlServiceState(),
): boolean => {
  if (platform === 'darwin') return true;
  return platform === 'win32' && service === 'running';
};

/**
 * Whether this app's own (Electron) stream host publishes: on a Mac only. On Windows the service's
 * publisher answers stream opens, so the app's connection never offers the desktop itself.
 */
export const electronPublishesDesktop = (platform: NodeJS.Platform = process.platform) =>
  platform === 'darwin';

/** Windows supports remote control but it is not on: viewers explain how to turn it on. */
export const remoteControlOff = (
  platform: NodeJS.Platform = process.platform,
  service: RemoteControlServiceState = remoteControlServiceState(),
) => platform === 'win32' && service !== 'running';

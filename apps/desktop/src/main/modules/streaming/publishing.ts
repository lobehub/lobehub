import {
  type RemoteControlCondition,
  remoteControlCondition,
  type RemoteControlFacts,
  remoteControlFacts,
} from './native/remoteControlCondition';
import {
  type RemoteControlServiceState,
  remoteControlServiceState,
} from './native/remoteControlService';

/**
 * Whether this desktop publishes its display to the account's other desktops. A Mac does. Windows
 * does while its remote control service runs for this account and can stream now
 * (LobeHub Cloud's native/remote-control-win, turned on in Settings › Devices): the service's publisher streams it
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

/**
 * The code this app's connection turns a viewer's open down with, which the viewer words (the
 * `streaming.ended.*` copy). On Windows it says what remote control lacks:
 * - `remote_control_off`: never turned on, uninstalled or turned off;
 * - `remote_control_other_account`: turned on while another LobeHub account was signed in;
 * - `remote_control_other_user`: another Windows user is at the PC;
 * - `remote_control_outdated`: the service's publisher speaks another protocol until it updates;
 * - `remote_control_unreachable`: on, but its publisher is not on the gateway to answer.
 */
export const publishRefusal = (
  platform: NodeJS.Platform = process.platform,
  service: RemoteControlServiceState = remoteControlServiceState(),
  facts: RemoteControlFacts = remoteControlFacts(),
) => {
  if (platform !== 'win32') return 'publishing_unavailable';
  switch (remoteControlCondition(service, facts)) {
    case 'on': {
      return 'remote_control_unreachable';
    }
    case 'otherUser': {
      return 'remote_control_other_user';
    }
    case 'outdated': {
      return 'remote_control_outdated';
    }
    case 'off': {
      return service === 'running' ? 'remote_control_other_account' : 'remote_control_off';
    }
  }
};

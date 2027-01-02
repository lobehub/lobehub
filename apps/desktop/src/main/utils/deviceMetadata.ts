import os from 'node:os';

import {
  DEVICE_REMOTE_CONTROL_METADATA_KEY,
  DEVICE_STREAMING_METADATA_KEY,
  DEVICE_TERMINAL_METADATA_KEY,
} from '@lobechat/types';
import { app } from 'electron';

import { publishesDesktop, remoteControlMetadata } from '@/modules/streaming/publishing';

/**
 * What this desktop reports about itself when it registers its device row. `streaming` is false for
 * a self-hosted server, which offers no remote view: the row then claims neither key.
 */
export const getDesktopDeviceMetadata = ({
  streaming,
}: {
  streaming: boolean;
}): Record<string, string> => ({
  // Which desktop this is: LobeHub and Lobot Desktop share the `desktop` channel, so clients
  // (Lobot mobile's "signed-in computers") read this rather than guess from the version.
  app: 'lobehub',
  appVersion: app.getVersion(),
  electron: process.versions.electron,
  node: process.versions.node,
  osRelease: os.release(),
  // Its gateway connection serves the terminal RPCs (`modules/terminal/remote`).
  [DEVICE_TERMINAL_METADATA_KEY]: '1',
  // A Mac publishes its display and Simulators to the account's other desktops, Windows its display
  // while its remote control service runs (`modules/streaming`); other platforms only view.
  ...(streaming && publishesDesktop() && { [DEVICE_STREAMING_METADATA_KEY]: '1' }),
  // Windows that cannot be streamed now: a viewer shows how to turn it on, or that another
  // Windows user is at it.
  ...(streaming &&
    remoteControlMetadata() && { [DEVICE_REMOTE_CONTROL_METADATA_KEY]: remoteControlMetadata() }),
});
